import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardDetail, CardEvent, Project } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import type { CliDriver } from '../src/drivers/index.js';
import { AgentLoop, parseMaxConcurrency } from '../src/loop.js';

describe('AgentLoop Coalescing & Cross-Card Concurrency', () => {
  it('coalesces multiple queued events for the same card into one execution round and cancels queued jobs on stop', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-coalesce-test-'));
    try {
      const imgFile = path.join(tmp, 'queued-shot.png');
      writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const agentId = '11111111-1111-4111-8111-111111111111';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const now = new Date().toISOString();

      const imgAtt = {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
        projectId,
        cardId,
        filename: 'queued-shot.png',
        mimeType: 'image/png',
        kind: 'image' as const,
        sizeBytes: 4,
        url: '/v1/attachments/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1/content',
        localPath: imgFile,
        uploadedByKind: 'human' as const,
        uploadedByName: '我',
        createdAt: now,
      };

      const ev1: CardEvent = {
        id: '99999999-9999-4999-8999-999999999991',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '第一轮任务', targetActorIds: [agentId] },
        createdAt: now,
      };
      const ev2: CardEvent = {
        id: '99999999-9999-4999-8999-999999999992',
        serverSeq: '2',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '补充截图要求', targetActorIds: [agentId] },
        attachments: [imgAtt],
        createdAt: now,
      };
      const ev3: CardEvent = {
        id: '99999999-9999-4999-8999-999999999993',
        serverSeq: '3',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '顺便把按钮间距再调小一点', targetActorIds: [agentId] },
        createdAt: now,
      };

      let releaseFirstRun!: () => void;
      const firstRunGate = new Promise<void>(resolve => {
        releaseFirstRun = resolve;
      });
      const runs: Array<{ prompt: string; imagePaths?: string[]; sessionId?: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          runs.push({ prompt: opts.prompt, imagePaths: opts.imagePaths, sessionId: opts.sessionId });
          await opts.onSessionStarted('sess-coalesce-1');
          if (runs.length === 1) {
            await firstRunGate;
          }
          return {
            driver: 'codex',
            sessionId: 'sess-coalesce-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      const project: Project = {
        id: projectId,
        name: '合并测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: agentId,
        parallelMode: 'isolated_dir',
        createdAt: now,
      };
      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: agentId,
        title: '连续评论合并测试',
        body: '正文',
        bodyPreview: '正文',
        status: 'doing',
        priority: 'medium',
        color: null,
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: 3,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [ev1],
        revisions: [],
        archivedAt: null,
        completedAt: null,
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        createdAt: now,
        updatedAt: now,
      };

      const pages: CardEvent[][] = [[ev1], [ev2, ev3]];
      let pageIdx = 0;

      const loop = new AgentLoop(
        {
          events: async cursor => {
            const batch = pages[pageIdx++] ?? [];
            const nextCursor = batch.at(-1)?.serverSeq ?? cursor;
            return { events: batch, nextCursor, hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => ev1,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          cardId,
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
      );

      let idleResolve!: () => void;
      const secondRoundDone = new Promise<void>(resolve => {
        idleResolve = resolve;
      });
      loop.onIdle = () => {
        if (runs.length === 1) {
          void loop.tick();
        } else if (runs.length >= 2) {
          idleResolve();
        }
      };

      await loop.init();
      // Start run 1 (blocked on firstRunGate)
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(runs).toHaveLength(1);

      // While run 1 is busy, ev2 & ev3 arrive on the same card
      card.events = [ev1, ev2, ev3];
      await loop.tick();
      expect(loop.state.jobs.filter(j => j.phase === 'queued')).toHaveLength(2);

      // Finish run 1 -> ev2 & ev3 should coalesce into ONE single resumed round
      releaseFirstRun();
      await secondRoundDone;
      await new Promise(resolve => setTimeout(resolve, 25));

      expect(runs).toHaveLength(2);
      expect(runs[1]?.sessionId).toBe('sess-coalesce-1');
      expect(runs[1]?.prompt).toContain('已自动合并到本轮一次性处理');
      expect(runs[1]?.prompt).toContain('补充截图要求');
      expect(runs[1]?.prompt).toContain('顺便把按钮间距再调小一点');
      expect(runs[1]?.imagePaths).toEqual([imgFile]);

      // Verify abortCard cancels queued events for that card
      const ev4: CardEvent = {
        ...ev3,
        id: '99999999-9999-4999-8999-999999999994',
        serverSeq: '4',
        data: { text: '会被停止取消的排队评论', targetActorIds: [agentId] },
      };
      loop.state.jobs.push({ event: ev4, phase: 'queued' });
      loop.abortCard(cardId, '5');
      expect(loop.state.jobs.filter(j => j.phase === 'queued')).toHaveLength(0);

      await loop.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validates maxConcurrency bounds cleanly', () => {
    expect(parseMaxConcurrency(undefined)).toBe(5);
    expect(parseMaxConcurrency('')).toBe(5);
    expect(parseMaxConcurrency(' 4 ')).toBe(4);
    expect(parseMaxConcurrency(1)).toBe(1);
    expect(parseMaxConcurrency(16)).toBe(16);
    expect(() => parseMaxConcurrency(0)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency(-2)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency(17)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency(2.5)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency('abc')).toThrow(/1～16/);
  });

  it('runs distinct cards in parallel up to maxConcurrency while keeping same-card runs serial and aborting per card', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-concurrency-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const cardA = '33333333-3333-4333-8333-333333333301';
      const cardB = '33333333-3333-4333-8333-333333333302';
      const cardC = '33333333-3333-4333-8333-333333333303';
      const now = new Date().toISOString();

      const makeEvent = (id: string, seq: string, cardId: string, text: string): CardEvent => ({
        id,
        serverSeq: seq,
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text, targetActorIds: [agentId] },
        createdAt: now,
      });

      const evA1 = makeEvent('55555555-5555-4555-8555-555555555501', '1', cardA, '任务 A 第 1 轮');
      const evB1 = makeEvent('55555555-5555-4555-8555-555555555502', '2', cardB, '任务 B 第 1 轮');
      const evC1 = makeEvent('55555555-5555-4555-8555-555555555503', '3', cardC, '任务 C 第 1 轮');
      const evA2 = makeEvent('55555555-5555-4555-8555-555555555504', '4', cardA, '任务 A 追问');

      const project: Project = {
        id: projectId,
        name: '并发测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: agentId,
        parallelMode: 'isolated_dir',
        createdAt: now,
      };

      const makeCard = (id: string, title: string, events: CardEvent[]): CardDetail => ({
        id,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title,
        body: '',
        bodyPreview: '',
        status: 'doing',
        priority: 'medium',
        color: null,
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: events.length,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events,
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const cards = new Map<string, CardDetail>([
        [cardA, makeCard(cardA, '卡片 A', [evA1])],
        [cardB, makeCard(cardB, '卡片 B', [evB1])],
        [cardC, makeCard(cardC, '卡片 C', [evC1])],
      ]);

      const activeDirs = new Set<string>();
      let maxObservedParallel = 0;
      const startedOrder: string[] = [];
      const gates = new Map<string, () => void>();
      const waitForStart = new Map<string, () => void>();
      const startPromises = new Map<string, Promise<void>>();
      const ensureStartPromise = (key: string) => {
        let p = startPromises.get(key);
        if (!p) {
          p = new Promise<void>(resolve => {
            waitForStart.set(key, resolve);
          });
          startPromises.set(key, p);
        }
        return p;
      };

      let aRunCount = 0;
      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          const cardTag = path.basename(opts.workDir);
          const runKey = cardTag === cardA ? `${cardA}#${++aRunCount}` : cardTag;
          startedOrder.push(runKey);
          activeDirs.add(opts.workDir);
          maxObservedParallel = Math.max(maxObservedParallel, activeDirs.size);
          await opts.onSessionStarted(`sess-${cardTag}`);
          waitForStart.get(runKey)?.();

          await new Promise<void>(resolve => {
            if (opts.signal.aborted) {
              resolve();
              return;
            }
            const onAbort = () => resolve();
            opts.signal.addEventListener('abort', onAbort, { once: true });
            gates.set(runKey, () => {
              opts.signal.removeEventListener('abort', onAbort);
              resolve();
            });
          });

          activeDirs.delete(opts.workDir);
          return {
            driver: 'codex',
            sessionId: `sess-${cardTag}`,
            outerExit: opts.signal.aborted ? null : 0,
            signal: opts.signal.aborted ? 'SIGTERM' : null,
            completed: !opts.signal.aborted,
            aborted: opts.signal.aborted,
          };
        },
      };

      const pages: CardEvent[][] = [[], [evA1, evB1, evC1], [evA2]];
      let pageIdx = 0;
      const comments: Array<{ cardId: string; text: string }> = [];

      const loop = new AgentLoop(
        {
          events: async cursor => {
            const batch = pages[pageIdx++] ?? [];
            const nextCursor = batch.at(-1)?.serverSeq ?? cursor;
            return { events: batch, nextCursor, hasMore: false };
          },
          card: async id => cards.get(id)!,
          project: async () => project,
          comment: async (cid, text) => {
            comments.push({ cardId: cid, text });
            return evA1;
          },
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          maxConcurrency: 2,
          workspacePreparer: async ({ cardId }) => ({
            workDir: path.join(tmp, cardId),
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, `${cardId}.json`),
          }),
        },
      );

      loop.onIdle = () => {
        void loop.tick();
      };

      await loop.init();
      const a1Started = ensureStartPromise(`${cardA}#1`);
      const bStarted = ensureStartPromise(cardB);
      const cStarted = ensureStartPromise(cardC);
      const a2Started = ensureStartPromise(`${cardA}#2`);

      // Dispatch first page: A and B start concurrently; C waits for a slot
      await loop.tick();
      await Promise.all([a1Started, bStarted]);
      expect(loop.activeCount).toBe(2);
      expect(loop.busy).toBe(true);
      expect(maxObservedParallel).toBe(2);
      expect(startedOrder).toEqual([`${cardA}#1`, cardB]);

      // Follow-up comment on A arrives while A is busy -> must NOT run concurrently on cardA
      cards.get(cardA)!.events = [evA1, evA2];
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(startedOrder).toEqual([`${cardA}#1`, cardB]);

      // Abort cardB only -> cardA stays running, freed slot picks up cardC
      loop.abortCard(cardB);
      await cStarted;
      expect(loop.activeCount).toBe(2);
      expect(comments.some(c => c.cardId === cardB && c.text.includes('已停止本轮执行'))).toBe(true);

      // Finish cardA#1 -> now cardA#2 starts sequentially on cardA while cardC is still running
      gates.get(`${cardA}#1`)?.();
      await a2Started;
      expect(loop.activeCount).toBe(2);

      // Finish cardC and cardA#2
      gates.get(cardC)?.();
      gates.get(`${cardA}#2`)?.();
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(loop.activeCount).toBe(0);
      expect(loop.busy).toBe(false);
      expect(maxObservedParallel).toBe(2);

      await loop.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('serializes cards sharing the same workDir without blocking cards in other workDirs, and stop() aborts all active cards', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-shared-dir-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const cardA = '33333333-3333-4333-8333-333333333311';
      const cardB = '33333333-3333-4333-8333-333333333312';
      const cardC = '33333333-3333-4333-8333-333333333313';
      const now = new Date().toISOString();
      const sharedDir = path.join(tmp, 'shared-repo');
      const otherDir = path.join(tmp, 'other-repo');

      const makeEvent = (id: string, seq: string, cardId: string): CardEvent => ({
        id,
        serverSeq: seq,
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: `执行 ${cardId}`, targetActorIds: [agentId] },
        createdAt: now,
      });

      const evA = makeEvent('55555555-5555-4555-8555-555555555601', '1', cardA);
      const evB = makeEvent('55555555-5555-4555-8555-555555555602', '2', cardB);
      const evC = makeEvent('55555555-5555-4555-8555-555555555603', '3', cardC);

      const project: Project = {
        id: projectId,
        name: '共享目录测试',
        description: '',
        rootPath: sharedDir,
        defaultAgentId: agentId,
        parallelMode: 'shared',
        createdAt: now,
      };

      const makeCard = (id: string, ev: CardEvent): CardDetail => ({
        id,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title: id,
        body: '',
        bodyPreview: '',
        status: 'doing',
        priority: 'medium',
        color: null,
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: 1,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [ev],
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const cards = new Map<string, CardDetail>([
        [cardA, makeCard(cardA, evA)],
        [cardB, makeCard(cardB, evB)],
        [cardC, makeCard(cardC, evC)],
      ]);

      const activeInShared = new Set<string>();
      let sharedOverlap = false;
      const startedCards: string[] = [];
      const gates = new Map<string, () => void>();
      const startResolvers = new Map<string, () => void>();
      const waitStarted = (cid: string) =>
        new Promise<void>(resolve => {
          startResolvers.set(cid, resolve);
        });

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          const cid = opts.prompt.includes(cardA) ? cardA : opts.prompt.includes(cardB) ? cardB : cardC;
          startedCards.push(cid);
          if (opts.workDir === sharedDir) {
            if (activeInShared.size > 0) sharedOverlap = true;
            activeInShared.add(cid);
          }
          await opts.onSessionStarted(`sess-${cid}`);
          startResolvers.get(cid)?.();

          await new Promise<void>(resolve => {
            if (opts.signal.aborted) {
              resolve();
              return;
            }
            const onAbort = () => resolve();
            opts.signal.addEventListener('abort', onAbort, { once: true });
            gates.set(cid, () => {
              opts.signal.removeEventListener('abort', onAbort);
              resolve();
            });
          });

          activeInShared.delete(cid);
          return {
            driver: 'codex',
            sessionId: `sess-${cid}`,
            outerExit: opts.signal.aborted ? null : 0,
            signal: opts.signal.aborted ? 'SIGTERM' : null,
            completed: !opts.signal.aborted,
            aborted: opts.signal.aborted,
          };
        },
      };

      let pollCount = 0;
      const loop = new AgentLoop(
        {
          events: async cursor => {
            pollCount += 1;
            if (pollCount === 1) {
              return { events: [], nextCursor: '0', hasMore: false };
            }
            if (pollCount === 2) {
              return { events: [evA, evB, evC], nextCursor: '3', hasMore: false };
            }
            return { events: [], nextCursor: cursor, hasMore: false };
          },
          card: async id => cards.get(id)!,
          project: async () => project,
          comment: async () => evA,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          maxConcurrency: 2,
          workspacePreparer: async ({ cardId }) => ({
            workDir: cardId === cardC ? otherDir : sharedDir,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, `${cardId}.json`),
          }),
        },
      );

      loop.onIdle = () => {
        void loop.tick();
      };

      await loop.init();
      const aStarted = waitStarted(cardA);
      const bStarted = waitStarted(cardB);
      const cStarted = waitStarted(cardC);

      // A and B share `sharedDir`; B must defer and yield its slot so C (otherDir) runs alongside A
      await loop.tick();
      await Promise.all([aStarted, cStarted]);
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(startedCards).toEqual([cardA, cardC]);
      expect(sharedOverlap).toBe(false);
      expect(loop.activeCount).toBe(2);

      // Finish A -> releases sharedDir and immediately unblocks B while C is still running
      gates.get(cardA)?.();
      await bStarted;
      expect(sharedOverlap).toBe(false);
      expect(loop.activeCount).toBe(2);

      // stop() should abort BOTH currently active cards (B and C) and mark them for recover
      await loop.stop();
      expect(loop.activeCount).toBe(0);
      expect(loop.state.jobs.find(j => j.event.id === evB.id)?.phase).toBe('recover');
      expect(loop.state.jobs.find(j => j.event.id === evC.id)?.phase).toBe('recover');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
