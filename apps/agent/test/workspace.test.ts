import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardDetail, CardEvent, CardParticipant, Project } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { execGit } from '../../../scripts/git-worktree.mjs';
import type { CliDriver } from '../src/drivers/index.js';
import { AgentLoop } from '../src/loop.js';
import { buildPrompt } from '../src/prompt.js';
import { prepareCardWorkspace } from '../src/workspace.js';

const agentId = '11111111-1111-4111-8111-111111111111';
const agentBId = '22222222-2222-4222-8222-222222222222';
const cardId = '33333333-3333-4333-8333-333333333331';
const projectId = '44444444-4444-4444-8444-444444444444';
const cardShort = cardId.slice(0, 8);
const branch = `slate/${cardShort}`;
const now = new Date().toISOString();

const pBase = { id: projectId, name: '测试', description: '', defaultAgentId: agentId, createdAt: now };
const proj = (m: Project['parallelMode'], rootPath: string): Project => ({ ...pBase, parallelMode: m, rootPath });
const evHead = {
  id: '55555555-5555-4555-8555-555555555701',
  serverSeq: '1',
  projectId,
  cardId,
  type: 'comment' as const,
};
const evWho = { actorKind: 'human' as const, actorId: 'u', actorName: '我', createdAt: now };
const ev: CardEvent = { ...evHead, ...evWho, data: { text: '@Codex', targetActorIds: [agentId] } };
const empty = { tags: [], checklist: [], outputs: [], attachments: [], decisions: [], children: [], revisions: [] };
const zeros = { checklistTotal: 0, checklistDone: 0, outputCount: 0, attachmentCount: 0, pendingDecisionCount: 0 };
const who = { createdByKind: 'human' as const, createdById: 'u', createdByName: '我' };
const dates = { archivedAt: null, completedAt: null, createdAt: now, updatedAt: now };
const pInfo = { agentId, agentName: 'Codex', driver: 'codex' as const, processing: true };
const pNil = { activityText: '', branch, lastOutcome: null, lastOutcomeEventId: null, lastOutcomeSummary: null };
const mkActor = (workDir: string): CardParticipant => ({ ...pInfo, ...pNil, workDir, updatedAt: now });
const cIds = { id: cardId, projectId, projectName: 'T', parentId: null, defaultAgentId: agentId, title: 'wt' };
const cBody = {
  body: '',
  bodyPreview: '',
  status: 'doing' as const,
  priority: 'high' as const,
  color: null,
  commentCount: 1,
};
const cPos = { position: 0, version: 1, events: [ev], ...empty, ...zeros, ...who, ...dates };
const mkCard = (participants: CardParticipant[] = []): CardDetail => ({ ...cIds, ...cBody, ...cPos, participants });
const wsBase = { branch: null, gitAvailable: true, skillPath: 'SKILL.md', runtimeConfigFile: 'rt.json' };
const mkWs = (dir: string, workDir: string) => ({ ...wsBase, workDir, projectRoot: dir, binDir: dir });

describe('Workspace & On-Demand Worktree', () => {
  it('prepares actor dirs in auto mode while preserving explicit worktree mode', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-ws-'));
    const [repoDir, plainDir, localDir, sandboxDir] = ['git', 'plain', 'local', 'sandbox'].map(n =>
      path.join(tmp, n),
    ) as [string, string, string, string];
    mkdirSync(repoDir);
    mkdirSync(plainDir);
    const git = (...a: string[]) => execGit(a, { stdio: 'ignore' });
    git('init', repoDir);
    git('-C', repoDir, 'config', 'user.email', 't@e.com');
    git('-C', repoDir, 'config', 'user.name', 'T');
    writeFileSync(path.join(repoDir, 'README.md'), '# Repo\n');
    git('-C', repoDir, 'add', 'README.md');
    git('-C', repoDir, 'commit', '-m', 'init');
    const credFile = path.join(tmp, 'cred.json');
    writeFileSync(credFile, '{}', { mode: 0o600 });
    const actorDir = (base: string) => path.join(base, '.slate-actors', cardShort);
    const wtDir = path.join(repoDir, '.slate-worktrees', cardShort);
    const baseOpts = { cardId, agentId, driver: 'codex' as const, credentialFile: credFile, localDir, sandboxDir };
    const cases: Array<[Project['parallelMode'], string, string, string | null, string | null, boolean]> = [
      ['auto', repoDir, actorDir(repoDir), null, repoDir, true],
      ['auto', plainDir, actorDir(plainDir), null, plainDir, false],
      ['auto', '', path.join(sandboxDir, 'cards', cardId), null, null, false],
      ['shared', repoDir, repoDir, null, repoDir, true],
      ['worktree', repoDir, wtDir, branch, repoDir, true],
    ];
    try {
      for (const [mode, rootPath, workDir, expBranch, projectRoot, gitAvailable] of cases) {
        const res = await prepareCardWorkspace({ ...baseOpts, project: proj(mode, rootPath), runId: mode });
        expect(res).toMatchObject({ workDir, branch: expBranch, projectRoot, gitAvailable });
        expect(existsSync(res.workDir)).toBe(true);
        if (mode === 'auto' && rootPath === repoDir) {
          expect(existsSync(path.join(repoDir, '.slate-worktrees'))).toBe(false);
          expect(existsSync(path.join(res.binDir, 'slate'))).toBe(true);
          expect(existsSync(path.join(res.binDir, 'slate.mjs'))).toBe(true);
          expect(existsSync(path.join(res.binDir, 'slate.cmd'))).toBe(true);
          expect(readFileSync(path.join(res.binDir, 'slate.cmd'), 'utf8')).toContain('%~dp0slate.mjs');
          const rt = JSON.parse(readFileSync(res.runtimeConfigFile, 'utf8')) as Record<string, unknown>;
          expect(rt).toMatchObject({ credentialFile: credFile, cardId, projectId, agentId, driver: 'codex' });
          expect(rt).toMatchObject({ parallelMode: 'auto', projectRoot: repoDir, workDir, branch: null });
        }
      }

      // A second agent on the same card reuses the exact same per-card worktree & branch
      const agentBWt = await prepareCardWorkspace({
        ...baseOpts,
        agentId: agentBId,
        driver: 'claude-code',
        project: proj('worktree', repoDir),
        runId: 'wt-agent-b',
      });
      expect(agentBWt).toMatchObject({ workDir: wtDir, branch, projectRoot: repoDir, gitAvailable: true });

      // Explicit worktree mode fails loudly instead of silently falling back to an empty actor dir
      const blockedCardId = '99999999-3333-4333-8333-333333333399';
      const blockedTarget = path.join(repoDir, '.slate-worktrees', blockedCardId.slice(0, 8));
      mkdirSync(path.dirname(blockedTarget), { recursive: true });
      writeFileSync(blockedTarget, 'blocking file');
      await expect(
        prepareCardWorkspace({
          ...baseOpts,
          cardId: blockedCardId,
          project: proj('worktree', repoDir),
          runId: 'blocked-wt',
        }),
      ).rejects.toThrow(/创建独立 Git worktree 失败/);

      // Non-worktree directory (e.g. legacy parent dir without .git) is rejected cleanly
      const legacyDirCardId = '88888888-3333-4333-8333-333333333388';
      const legacyParent = path.join(repoDir, '.slate-worktrees', legacyDirCardId.slice(0, 8));
      mkdirSync(path.join(legacyParent, '11111111'), { recursive: true });
      await expect(
        prepareCardWorkspace({
          ...baseOpts,
          cardId: legacyDirCardId,
          project: proj('worktree', repoDir),
          runId: 'legacy-dir-wt',
        }),
      ).rejects.toThrow(/不是有效的 Git worktree/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('guides slate worktree in buildPrompt, suppresses in shared mode, and handles resume/handoff/missing worktree', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-prompt-'));
    const repoDir = path.join(tmp, 'repo');
    const actorDir = path.join(repoDir, '.slate-actors', cardShort);
    const wtDir = path.join(repoDir, '.slate-worktrees', cardShort);
    mkdirSync(wtDir, { recursive: true });
    const promptFor = (
      mode: Project['parallelMode'],
      participants: CardParticipant[] = [],
      workDir = actorDir,
      identity: { agentId: string; agentName: string; driver: 'codex' | 'claude-code' } = {
        agentId,
        agentName: 'Codex',
        driver: 'codex',
      },
    ) =>
      buildPrompt({
        agentName: identity.agentName,
        driver: identity.driver,
        card: mkCard(participants),
        event: ev,
        workspace: mkWs(repoDir, workDir),
        project: proj(mode, repoDir),
        agentId: identity.agentId,
      });
    try {
      const autoPrompt = promptFor('auto');
      expect(autoPrompt).toContain(`项目原目录（只读参考，含 Git 仓库）：${repoDir}`);
      expect(autoPrompt).toContain('隔离策略：parallelMode=auto（支持 `slate worktree`）');

      const sharedPrompt = promptFor('shared', [], repoDir);
      expect(sharedPrompt).toContain('共享项目原目录，parallelMode=shared');
      expect(sharedPrompt).not.toContain('项目原目录（只读参考');
      expect(sharedPrompt).not.toContain('slate worktree');

      const p = mkActor(wtDir);
      expect(promptFor('auto', [p])).toContain(`本卡已有独立 Git worktree：${wtDir}（分支：${branch}）`);
      expect(promptFor('auto', [p])).not.toContain('支持 `slate worktree`');

      // Another agent joining the card inherits the worktree created by agent A
      const handoffPrompt = promptFor('auto', [p], actorDir, {
        agentId: agentBId,
        agentName: 'Claude',
        driver: 'claude-code',
      });
      expect(handoffPrompt).toContain(`本卡已有独立 Git worktree：${wtDir}（分支：${branch}）`);
      expect(handoffPrompt).not.toContain('支持 `slate worktree`');

      // Legacy per-actor worktree recorded on card_participants remains compatible
      const legacyWtDir = path.join(repoDir, '.slate-worktrees', cardShort, agentId.slice(0, 8));
      const legacyBranch = `slate/${cardShort}/codex-${agentId.slice(0, 8)}`;
      mkdirSync(legacyWtDir, { recursive: true });
      const legacyActor: CardParticipant = { ...p, workDir: legacyWtDir, branch: legacyBranch };
      expect(promptFor('auto', [legacyActor])).toContain(
        `本卡已有独立 Git worktree：${legacyWtDir}（分支：${legacyBranch}）`,
      );

      rmSync(wtDir, { recursive: true, force: true });
      expect(promptFor('auto', [p])).not.toContain('本卡已有独立 Git worktree');
      expect(promptFor('auto', [p])).toContain('隔离策略：parallelMode=auto（支持 `slate worktree`）');

      const nonGitPrompt = buildPrompt({
        agentName: 'Codex',
        driver: 'codex',
        card: mkCard(),
        event: ev,
        workspace: { ...mkWs(repoDir, actorDir), gitAvailable: false },
        project: proj('auto', repoDir),
        agentId,
      });
      expect(nonGitPrompt).toContain(`项目原目录（只读参考，非 Git 仓库或尚无提交）：${repoDir}`);
      expect(nonGitPrompt).not.toContain('slate worktree');

      const sandboxPrompt = buildPrompt({
        agentName: 'Codex',
        driver: 'codex',
        card: mkCard(),
        event: ev,
        workspace: { ...wsBase, workDir: '/tmp/sandbox', projectRoot: null, gitAvailable: false, binDir: '/tmp/bin' },
        project: proj('auto', ''),
        agentId,
      });
      expect(sandboxPrompt).toContain('独立沙箱目录；当前项目未绑定本地代码目录');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('states factual clarify constraints and card_created status without prescribing actions', () => {
    const clarifyEv: CardEvent = {
      ...ev,
      type: 'card_clarify_requested',
      data: { agentId, agentName: 'Codex', note: '重点看多实例隔离' },
    };
    const prompt = buildPrompt({
      agentName: 'Codex',
      driver: 'codex',
      card: mkCard(),
      event: clarifyEv,
      workspace: mkWs('/tmp/repo', '/tmp/actor'),
      project: proj('auto', '/tmp/repo'),
      agentId,
    });
    expect(prompt).toContain('用户发起了正式执行前的卡片梳理请求（当前状态：doing）');
    expect(prompt).toContain('对项目代码仅只读查阅，不修改仓库代码，不推进卡片状态');
    expect(prompt).toContain('用户补充说明：重点看多实例隔离');

    const todoCreatedEv: CardEvent = {
      ...ev,
      type: 'card_created',
      data: { routingReason: 'mention', targetActorIds: [agentId] },
    };
    const todoCreatedPrompt = buildPrompt({
      agentName: 'Codex',
      driver: 'codex',
      card: { ...mkCard(), status: 'todo' },
      event: todoCreatedEv,
      workspace: mkWs('/tmp/repo', '/tmp/actor'),
      project: proj('auto', '/tmp/repo'),
      agentId,
    });
    expect(todoCreatedPrompt).toContain('用户新建了卡片（当前状态：todo）并提及了你。');
    expect(todoCreatedPrompt).not.toContain('指派给你开始执行');
  });

  it('formats decision_resolved events as structured trigger prompt and timeline history', () => {
    const resolvedEv: CardEvent = {
      ...ev,
      type: 'decision_resolved',
      data: {
        decisionId: 'd1',
        question: '鉴权方案选择哪种实现？',
        selectedOptionId: 'token',
        selectedOptionLabel: '静态 Token',
        note: '先用 Token，方便联调',
        targetActorIds: [agentId],
      },
    };
    const triggerPrompt = buildPrompt({
      agentName: 'Codex',
      driver: 'codex',
      card: mkCard(),
      event: resolvedEv,
      workspace: mkWs('/tmp/repo', '/tmp/actor'),
      project: proj('auto', '/tmp/repo'),
      agentId,
    });
    expect(triggerPrompt).toContain('用户已拍板决策「鉴权方案选择哪种实现？」：');
    expect(triggerPrompt).toContain('- 选择方案：静态 Token');
    expect(triggerPrompt).toContain('- 补充说明：先用 Token，方便联调');

    const followUpPrompt = buildPrompt({
      agentName: 'Codex',
      driver: 'codex',
      card: { ...mkCard(), events: [resolvedEv] },
      event: { ...ev, id: '55555555-5555-4555-8555-555555555599', serverSeq: '2' },
      workspace: mkWs('/tmp/repo', '/tmp/actor'),
      project: proj('auto', '/tmp/repo'),
      agentId,
    });
    expect(followUpPrompt).toContain('- 用户 拍板了决策「鉴权方案选择哪种实现？」：静态 Token — 先用 Token，方便联调');
  });

  it('preserves existing worktree on initial processing and omits workDir in activity heartbeats', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-hb-'));
    const [actorDir, wtDir] = [path.join(tmp, 'actor'), path.join(tmp, 'wt')] as const;
    mkdirSync(wtDir);
    const card = mkCard([mkActor(wtDir)]);
    const payloads: Array<{ workDir?: string; branch?: string; activityText: string }> = [];
    let polled = false;
    const driver: CliDriver = {
      type: 'codex',
      authMode: 'device_flow',
      binaryPath: () => '/usr/local/bin/codex',
      checkAuth: async () => ({ loginState: 'logged_in' }),
      run: async opts => {
        await opts.onSessionStarted('sess-1');
        opts.onActivity?.('正在独立分支修改测试');
        return { driver: 'codex', sessionId: 'sess-1', outerExit: 0, signal: null, completed: true, aborted: false };
      },
    };
    const f = (n: string) => path.join(tmp, n);
    const loop = new AgentLoop(
      {
        events: async () => {
          if (polled) return { events: [], nextCursor: '1', hasMore: false };
          polled = true;
          return { events: [ev], nextCursor: '1', hasMore: false };
        },
        card: async () => card,
        project: async () => proj('auto', tmp),
        comment: async () => ev,
        processing: async (_c, body) => {
          payloads.push(body);
          return { ok: true };
        },
        processingClear: async () => ({ ok: true }),
      },
      driver,
      {
        agentId,
        agentName: 'Codex',
        credentialFile: f('c'),
        cursorFile: f('k'),
        sessionsFile: f('s'),
        recordsDir: f('r'),
        cardId,
        workspacePreparer: async () => mkWs(tmp, actorDir),
      },
    );
    try {
      const idle = new Promise<void>(resolve => {
        loop.onIdle = resolve;
      });
      await loop.init();
      await loop.tick();
      await idle;
      await loop.stop();
      expect(payloads[0]).toMatchObject({ workDir: wtDir, branch });
      expect([payloads[1]?.activityText, payloads[1]?.workDir, payloads[1]?.branch]).toEqual([
        '正在独立分支修改测试',
        undefined,
        undefined,
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('installs native slate-card skills in shared and worktree repos while keeping git status clean and preserving user guide files', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-ws-skill-'));
    const [repoDir, plainDir, localDir, sandboxDir] = ['git', 'plain', 'local', 'sandbox'].map(n =>
      path.join(tmp, n),
    ) as [string, string, string, string];
    mkdirSync(repoDir);
    mkdirSync(plainDir);
    const git = (...a: string[]) => execGit(a, { stdio: 'ignore' });
    git('init', repoDir);
    git('-C', repoDir, 'config', 'user.email', 't@e.com');
    git('-C', repoDir, 'config', 'user.name', 'T');
    writeFileSync(path.join(repoDir, 'AGENTS.md'), '# Existing User Agents Guide\n');
    writeFileSync(path.join(repoDir, 'CLAUDE.md'), '# Existing User Claude Guide\n');
    git('-C', repoDir, 'add', 'AGENTS.md', 'CLAUDE.md');
    git('-C', repoDir, 'commit', '-m', 'init');

    const credFile = path.join(tmp, 'cred.json');
    writeFileSync(credFile, '{}', { mode: 0o600 });

    try {
      const sharedCodex = await prepareCardWorkspace({
        project: proj('shared', repoDir),
        cardId,
        agentId,
        driver: 'codex',
        credentialFile: credFile,
        runId: 'shared-codex',
        localDir,
        sandboxDir,
      });
      const sharedClaude = await prepareCardWorkspace({
        project: proj('shared', repoDir),
        cardId,
        agentId,
        driver: 'claude-code',
        credentialFile: credFile,
        runId: 'shared-claude',
        localDir,
        sandboxDir,
      });

      expect(sharedCodex.skillPath).toBe(path.join(repoDir, '.agents/skills/slate-card/SKILL.md'));
      expect(sharedClaude.skillPath).toBe(path.join(repoDir, '.claude/skills/slate-card/SKILL.md'));
      expect(existsSync(sharedCodex.skillPath)).toBe(true);
      expect(existsSync(sharedClaude.skillPath)).toBe(true);
      // Must never overwrite existing user AGENTS.md / CLAUDE.md
      expect(readFileSync(path.join(repoDir, 'AGENTS.md'), 'utf8')).toBe('# Existing User Agents Guide\n');
      expect(readFileSync(path.join(repoDir, 'CLAUDE.md'), 'utf8')).toBe('# Existing User Claude Guide\n');

      // Git status stays completely clean and info/exclude entries are idempotent
      expect(String(execGit(['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })).trim()).toBe('');
      const excludeText = readFileSync(path.join(repoDir, '.git/info/exclude'), 'utf8');
      expect(excludeText.match(/\.agents\/skills\/slate-card\//g)?.length).toBe(1);
      expect(excludeText.match(/\.claude\/skills\/slate-card\//g)?.length).toBe(1);

      // Worktree mode also installs native skill cleanly without dirtying worktree or root repo git status
      const wtRes = await prepareCardWorkspace({
        project: proj('worktree', repoDir),
        cardId,
        agentId,
        driver: 'codex',
        credentialFile: credFile,
        runId: 'wt-codex',
        localDir,
        sandboxDir,
      });
      expect(wtRes.skillPath).toBe(path.join(wtRes.workDir, '.agents/skills/slate-card/SKILL.md'));
      expect(existsSync(wtRes.skillPath)).toBe(true);
      expect(String(execGit(['-C', wtRes.workDir, 'status', '--porcelain'], { encoding: 'utf8' })).trim()).toBe('');
      expect(String(execGit(['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })).trim()).toBe('');

      // Auto mode creates .slate-actors inside the repo while keeping root repo git status clean
      const autoRes = await prepareCardWorkspace({
        project: proj('auto', repoDir),
        cardId,
        agentId,
        driver: 'codex',
        credentialFile: credFile,
        runId: 'auto-codex',
        localDir,
        sandboxDir,
      });
      expect(existsSync(autoRes.workDir)).toBe(true);
      expect(String(execGit(['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })).trim()).toBe('');
      const updatedExclude = readFileSync(path.join(repoDir, '.git/info/exclude'), 'utf8');
      expect(updatedExclude.match(/\.slate-worktrees\//g)?.length).toBe(1);
      expect(updatedExclude.match(/\.slate-actors\//g)?.length).toBe(1);

      // Subsequent turns keep existing SKILL.md and AGENTS.md untouched (preserving content & mtime) and self-heal if removed
      const autoGuidePath = path.join(autoRes.workDir, 'AGENTS.md');
      writeFileSync(autoRes.skillPath, '# Frozen Skill Snapshot\n');
      writeFileSync(autoGuidePath, '# Frozen Guide Snapshot\n');
      const skillMtimeBefore = statSync(autoRes.skillPath).mtimeMs;
      const guideMtimeBefore = statSync(autoGuidePath).mtimeMs;
      await prepareCardWorkspace({
        project: proj('auto', repoDir),
        cardId,
        agentId,
        driver: 'codex',
        credentialFile: credFile,
        runId: 'auto-codex-2',
        localDir,
        sandboxDir,
      });
      expect(readFileSync(autoRes.skillPath, 'utf8')).toBe('# Frozen Skill Snapshot\n');
      expect(readFileSync(autoGuidePath, 'utf8')).toBe('# Frozen Guide Snapshot\n');
      expect(statSync(autoRes.skillPath).mtimeMs).toBe(skillMtimeBefore);
      expect(statSync(autoGuidePath).mtimeMs).toBe(guideMtimeBefore);

      rmSync(autoRes.skillPath);
      await prepareCardWorkspace({
        project: proj('auto', repoDir),
        cardId,
        agentId,
        driver: 'codex',
        credentialFile: credFile,
        runId: 'auto-codex-3',
        localDir,
        sandboxDir,
      });
      expect(readFileSync(autoRes.skillPath, 'utf8')).toContain('slate-card');

      // Non-git shared directory installs skill without failing on git exclude
      const plainShared = await prepareCardWorkspace({
        project: proj('shared', plainDir),
        cardId,
        agentId,
        driver: 'antigravity',
        credentialFile: credFile,
        runId: 'shared-plain',
        localDir,
        sandboxDir,
      });
      expect(plainShared.skillPath).toBe(path.join(plainDir, '.agents/skills/slate-card/SKILL.md'));
      expect(existsSync(plainShared.skillPath)).toBe(true);

      // pi-agent writes .pi/skills/slate-card + AGENTS.md in auto mode and keeps git status clean in shared mode
      const piCardId = '77777777-3333-4333-8333-333333333377';
      const piAgentId = '22222222-2222-4222-8222-222222222222';
      const piAuto = await prepareCardWorkspace({
        project: proj('auto', repoDir),
        cardId: piCardId,
        agentId: piAgentId,
        driver: 'pi-agent',
        credentialFile: credFile,
        runId: 'auto-pi',
        localDir,
        sandboxDir,
      });
      expect(piAuto.skillPath).toBe(path.join(piAuto.workDir, '.pi/skills/slate-card/SKILL.md'));
      expect(existsSync(piAuto.skillPath)).toBe(true);
      expect(readFileSync(path.join(piAuto.workDir, 'AGENTS.md'), 'utf8')).toContain('.pi/skills/slate-card/SKILL.md');

      const piShared = await prepareCardWorkspace({
        project: proj('shared', repoDir),
        cardId,
        agentId,
        driver: 'pi-agent',
        credentialFile: credFile,
        runId: 'shared-pi',
        localDir,
        sandboxDir,
      });
      expect(piShared.skillPath).toBe(path.join(repoDir, '.pi/skills/slate-card/SKILL.md'));
      expect(readFileSync(path.join(repoDir, '.git/info/exclude'), 'utf8')).toContain('.pi/skills/slate-card/');
      expect(String(execGit(['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })).trim()).toBe('');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
