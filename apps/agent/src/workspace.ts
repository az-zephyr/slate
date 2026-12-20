import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DriverType, Project } from '@slate/contracts';
import {
  ensureGitInfoExclude,
  ensureWorktree,
  isGitRepoWithCommit,
  resolveCardWorktreeTarget,
} from '../../../scripts/git-worktree.mjs';
import { DRIVER_SPECS } from './drivers/index.js';
import { atomicJson, local, resolveUserPath, root, sandboxDefault } from './local.js';

export { ensureWorktree, isGitRepoWithCommit, resolveCardWorktreeTarget };

export interface PreparedWorkspace {
  workDir: string;
  branch: string | null;
  projectRoot?: string | null;
  gitAvailable?: boolean;
  binDir: string;
  skillPath: string;
  runtimeConfigFile: string;
}

export interface PreparedCardWorkspace extends PreparedWorkspace {
  projectRoot: string | null;
  gitAvailable: boolean;
}

async function writeFileIfMissing(filePath: string, content: string, mode = 0o600): Promise<void> {
  try {
    await writeFile(filePath, content, { mode, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'EEXIST') return;
    throw err;
  }
}

async function writeSlateLauncher(binDir: string, runtimeConfigFile: string): Promise<void> {
  await mkdir(binDir, { recursive: true, mode: 0o700 });
  const entryScript = path.join(binDir, 'slate.mjs');
  const entryBody = `import { main } from ${JSON.stringify(pathToFileURL(path.join(root, 'scripts/slate-cli.mjs')).href)};\nprocess.exitCode = await main(${JSON.stringify(runtimeConfigFile)});\n`;
  await writeFile(entryScript, entryBody, { mode: 0o600 });

  // POSIX shell (macOS / Linux / Windows Git Bash)
  const slateBin = path.join(binDir, 'slate');
  const unixLauncher =
    process.platform === 'win32'
      ? `#!/bin/sh\nbasedir=$(dirname "$0")\nexec ${JSON.stringify(process.execPath.replace(/\\/g, '/'))} "$basedir/slate.mjs" "$@"\n`
      : `#!${process.execPath}\n${entryBody}`;
  await writeFile(slateBin, unixLauncher, { mode: 0o700 });
  await chmod(slateBin, 0o700);

  // Windows cmd.exe / PowerShell shim
  const slateCmd = path.join(binDir, 'slate.cmd');
  const winLauncher = `@ECHO OFF\r\n"${process.execPath}" "%~dp0slate.mjs" %*\r\n`;
  await writeFile(slateCmd, winLauncher, { mode: 0o700 });
}

export async function prepareCardWorkspace(options: {
  project: Project;
  cardId: string;
  agentId: string;
  driver: DriverType;
  credentialFile: string;
  runId: string;
  localDir?: string;
  sandboxDir?: string;
}): Promise<PreparedCardWorkspace> {
  const { project, cardId, agentId, driver, credentialFile, runId } = options;
  const baseLocalDir = options.localDir ?? local;
  const baseSandboxDir = options.sandboxDir ?? sandboxDefault;
  const cardShort = cardId.slice(0, 8);
  const hasRoot = Boolean(project.rootPath?.trim());

  let workDir: string;
  let branch: string | null = null;
  let projectRoot: string | null = null;
  let gitAvailable = false;
  let isSandboxOrIsolated = true;

  if (hasRoot) {
    const resolvedRoot = resolveUserPath(project.rootPath);
    await mkdir(resolvedRoot, { recursive: true });
    projectRoot = resolvedRoot;
    gitAvailable = isGitRepoWithCommit(resolvedRoot);
    const mode = project.parallelMode;
    if (mode === 'worktree' && gitAvailable) {
      const target = resolveCardWorktreeTarget(resolvedRoot, { cardId });
      const wt = await ensureWorktree(resolvedRoot, target.worktreeDir, target.branch);
      if (!wt.ok) {
        throw new Error(`创建独立 Git worktree 失败：${wt.error}`);
      }
      workDir = target.worktreeDir;
      branch = target.branch;
      isSandboxOrIsolated = false;
    } else if (mode === 'shared') {
      workDir = resolvedRoot;
      isSandboxOrIsolated = false;
    } else {
      workDir = path.join(resolvedRoot, '.slate-actors', cardShort);
      await mkdir(workDir, { recursive: true });
    }
  } else {
    workDir = path.join(baseSandboxDir, 'cards', cardId);
    await mkdir(workDir, { recursive: true });
  }

  // Keep runtime config & slate CLI launcher inside .local so we never pollute real Git repos!
  const runtimeConfigFile = path.join(baseLocalDir, 'runtimes', `${agentId}-${cardId}.json`);
  await atomicJson(runtimeConfigFile, {
    credentialFile,
    cardId,
    projectId: project.id,
    agentId,
    driver,
    parallelMode: project.parallelMode,
    projectRoot,
    workDir,
    branch,
    runId,
  });

  const binDir = path.join(baseLocalDir, 'bins', `${agentId}-${cardId}`);
  await writeSlateLauncher(binDir, runtimeConfigFile);

  const spec = DRIVER_SPECS[driver];
  const relSkillDir = spec.skillDir;
  const targetDir = path.join(workDir, relSkillDir);
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const skillPath = path.join(targetDir, 'SKILL.md');
  const skillContent = await readFile(path.join(root, 'skills/slate-card/SKILL.md'), 'utf8');
  const existingSkill = existsSync(skillPath) ? await readFile(skillPath, 'utf8').catch(() => null) : null;
  if (existingSkill !== skillContent) {
    await writeFile(skillPath, skillContent, { mode: 0o600 });
  }

  if (isSandboxOrIsolated) {
    await writeFileIfMissing(
      path.join(workDir, spec.guideFile),
      `请阅读并遵循 ${relSkillDir}/SKILL.md，使用 PATH 上的 slate CLI 读写与编辑任务卡片。\n`,
    );
    if (projectRoot) {
      await ensureGitInfoExclude(projectRoot, ['.slate-actors/']);
    }
  } else {
    // Keep real business Git repos & worktrees clean without touching .gitignore or user AGENTS.md/CLAUDE.md.
    const skillExcludes = [...new Set(Object.values(DRIVER_SPECS).map(s => `${s.skillDir}/`))];
    await ensureGitInfoExclude(workDir, skillExcludes);
  }

  return { workDir, branch, projectRoot, gitAvailable, binDir, skillPath, runtimeConfigFile };
}

export async function prepareAssistantReadOnlyCli(options: {
  projectId: string;
  agentId: string;
  credentialFile: string;
  runId: string;
}): Promise<{ binDir: string; runtimeConfigFile: string }> {
  const { projectId, agentId, credentialFile, runId } = options;
  const runtimeConfigFile = path.join(local, 'runtimes', `assistant-${agentId}-${projectId}.json`);
  await atomicJson(runtimeConfigFile, {
    credentialFile,
    projectId,
    runId,
    readOnly: true,
  });

  const binDir = path.join(local, 'bins', `assistant-${agentId}-${projectId}`);
  await writeSlateLauncher(binDir, runtimeConfigFile);

  return { binDir, runtimeConfigFile };
}
