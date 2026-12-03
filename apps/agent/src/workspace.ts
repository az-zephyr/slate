import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DriverType, Project } from '@slate/contracts';
import { atomicJson, local, resolveUserPath, root, sandboxDefault } from './local.js';

export interface PreparedWorkspace {
  workDir: string;
  branch: string | null;
  binDir: string;
  skillPath: string;
  runtimeConfigFile: string;
}

function isGitRepoWithCommit(dir: string): boolean {
  try {
    execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'rev-parse', '--verify', 'HEAD'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function ensureWorktree(repoDir: string, worktreeDir: string, branch: string): Promise<boolean> {
  try {
    const st = await stat(worktreeDir);
    if (st.isDirectory()) return true;
  } catch {
    /* create below */
  }

  await mkdir(path.dirname(worktreeDir), { recursive: true });
  try {
    // Reuse branch if it already exists, otherwise create it from HEAD.
    let branchExists = false;
    try {
      execFileSync('git', ['-C', repoDir, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`], {
        stdio: 'ignore',
      });
      branchExists = true;
    } catch {
      branchExists = false;
    }
    if (branchExists) {
      execFileSync('git', ['-C', repoDir, 'worktree', 'add', worktreeDir, branch], { stdio: 'ignore' });
    } else {
      execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-b', branch, worktreeDir, 'HEAD'], { stdio: 'ignore' });
    }
    return true;
  } catch {
    return false;
  }
}

export async function prepareCardWorkspace(options: {
  project: Project;
  cardId: string;
  agentId: string;
  driver: DriverType;
  credentialFile: string;
  runId: string;
}): Promise<PreparedWorkspace> {
  const { project, cardId, agentId, driver, credentialFile, runId } = options;
  const cardShort = cardId.slice(0, 8);
  const actorShort = agentId.slice(0, 8);
  const hasRoot = Boolean(project.rootPath?.trim());

  let workDir: string;
  let branch: string | null = null;
  let isSandboxOrIsolated = true;

  if (hasRoot) {
    const resolvedRoot = resolveUserPath(project.rootPath);
    await mkdir(resolvedRoot, { recursive: true });
    const mode = project.parallelMode;
    if ((mode === 'auto' || mode === 'worktree') && isGitRepoWithCommit(resolvedRoot)) {
      const candidateBranch = `slate/${cardShort}/${driver}-${actorShort}`;
      const worktreeDir = path.join(resolvedRoot, '.slate-worktrees', cardShort, actorShort);
      if (await ensureWorktree(resolvedRoot, worktreeDir, candidateBranch)) {
        workDir = worktreeDir;
        branch = candidateBranch;
        isSandboxOrIsolated = false;
      } else {
        workDir = path.join(resolvedRoot, '.slate-actors', cardShort, actorShort);
        await mkdir(workDir, { recursive: true });
      }
    } else if (mode === 'shared') {
      workDir = resolvedRoot;
      isSandboxOrIsolated = false;
    } else {
      workDir = path.join(resolvedRoot, '.slate-actors', cardShort, actorShort);
      await mkdir(workDir, { recursive: true });
    }
  } else {
    workDir = path.join(sandboxDefault, 'cards', cardId, 'actors', agentId);
    await mkdir(workDir, { recursive: true });
  }

  // Keep runtime config & slate CLI launcher inside .local so we never pollute real Git repos!
  const runtimeConfigFile = path.join(local, 'runtimes', `${agentId}-${cardId}.json`);
  await atomicJson(runtimeConfigFile, {
    credentialFile,
    cardId,
    projectId: project.id,
    runId,
  });

  const binDir = path.join(local, 'bins', `${agentId}-${cardId}`);
  await mkdir(binDir, { recursive: true, mode: 0o700 });
  const launcher = `#!${process.execPath}\nimport { main } from ${JSON.stringify(pathToFileURL(path.join(root, 'scripts/slate-cli.mjs')).href)};\nprocess.exitCode = await main(${JSON.stringify(runtimeConfigFile)});\n`;
  const slateBin = path.join(binDir, 'slate');
  await writeFile(slateBin, launcher, { mode: 0o700 });
  await chmod(slateBin, 0o700);

  const sourceSkill = path.join(root, 'skills/slate-card/SKILL.md');
  let skillPath = sourceSkill;

  // In isolated/sandbox dirs, also copy SKILL.md into the driver's expected local skill folder.
  if (isSandboxOrIsolated) {
    const skillContent = await readFile(sourceSkill, 'utf8');
    const relSkillDir = driver === 'claude-code' ? '.claude/skills/slate-card' : '.agents/skills/slate-card';
    const targetDir = path.join(workDir, relSkillDir);
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    skillPath = path.join(targetDir, 'SKILL.md');
    await writeFile(skillPath, skillContent, { mode: 0o600 });
    const guideFile = driver === 'claude-code' ? 'CLAUDE.md' : 'AGENTS.md';
    await writeFile(
      path.join(workDir, guideFile),
      `请阅读并遵循 ${relSkillDir}/SKILL.md，使用 PATH 上的 slate CLI 读写与编辑任务卡片。\n`,
      { mode: 0o600 },
    );
  }

  return { workDir, branch, binDir, skillPath, runtimeConfigFile };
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
  await mkdir(binDir, { recursive: true, mode: 0o700 });
  const launcher = `#!${process.execPath}\nimport { main } from ${JSON.stringify(pathToFileURL(path.join(root, 'scripts/slate-cli.mjs')).href)};\nprocess.exitCode = await main(${JSON.stringify(runtimeConfigFile)});\n`;
  const slateBin = path.join(binDir, 'slate');
  await writeFile(slateBin, launcher, { mode: 0o700 });
  await chmod(slateBin, 0o700);

  return { binDir, runtimeConfigFile };
}
