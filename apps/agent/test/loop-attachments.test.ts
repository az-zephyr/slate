import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardAttachment, ClaimedAssistantRunPayload } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { AssistantRunner } from '../src/assistant.js';
import { codexArgs } from '../src/drivers/codex.js';
import { AgentLoop } from '../src/loop.js';
import {
  makeCommentEvent,
  makeLoopOptions,
  makeSuccessResult,
  makeTestCard,
  makeTestDriver,
  makeTestProject,
  TEST_AGENT_ID,
  TEST_CARD_ID,
  TEST_PROJECT_ID,
} from './loop-fixtures.js';

function makeAttachmentFixture(
  overrides: Partial<CardAttachment> &
    Pick<CardAttachment, 'id' | 'filename' | 'mimeType' | 'kind' | 'sizeBytes' | 'localPath'>,
): CardAttachment {
  return {
    projectId: TEST_PROJECT_ID,
    cardId: TEST_CARD_ID,
    url: `/v1/attachments/${overrides.id}/content`,
    uploadedByKind: 'human',
    uploadedByName: '我',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('AgentLoop & AssistantRunner Attachments', () => {
  it('places codex -i image flags before --cd on fresh runs and before sessionId on resumed runs', () => {
    const freshArgs = codexArgs('/tmp/work', undefined, {
      skipPermissions: true,
      imagePaths: ['/tmp/a.png', '/tmp/a.png', '/tmp/b.webp'],
    });
    expect(freshArgs.indexOf('-i')).toBeGreaterThan(0);
    expect(freshArgs.indexOf('-i')).toBeLessThan(freshArgs.indexOf('--cd'));
    expect(freshArgs.filter(a => a === '-i')).toHaveLength(2);
    expect(freshArgs).toContain('/tmp/a.png');
    expect(freshArgs).toContain('/tmp/b.webp');

    const resumeArgs = codexArgs('/tmp/work', 'sess-img', {
      skipPermissions: true,
      imagePaths: ['/tmp/a.png'],
    });
    const resumeIdx = resumeArgs.indexOf('resume');
    const imgIdx = resumeArgs.indexOf('-i');
    const sessIdx = resumeArgs.indexOf('sess-img');
    expect(resumeIdx).toBeGreaterThan(0);
    expect(imgIdx).toBeGreaterThan(resumeIdx);
    expect(sessIdx).toBeGreaterThan(imgIdx);
  });

  it('injects card attachments on fresh runs and only new comment attachments on resumed runs', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-attach-test-'));
    try {
      const imgFile = path.join(tmp, 'mockup.png');
      const logFile = path.join(tmp, 'crash.log');
      writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      writeFileSync(logFile, 'stacktrace line 1\n');

      const attachments = [
        makeAttachmentFixture({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
          filename: 'mockup.png',
          mimeType: 'image/png',
          kind: 'image',
          sizeBytes: 4,
          localPath: imgFile,
        }),
        makeAttachmentFixture({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
          filename: 'crash.log',
          mimeType: 'text/plain',
          kind: 'file',
          sizeBytes: 18,
          localPath: logFile,
        }),
      ];

      const cardRuns: Array<{ prompt: string; imagePaths?: string[] }> = [];
      const cardDriver = makeTestDriver(async opts => {
        cardRuns.push({ prompt: opts.prompt, imagePaths: opts.imagePaths });
        await opts.onSessionStarted('sess-att-1');
        return makeSuccessResult('codex', 'sess-att-1');
      });

      const ev = makeCommentEvent({
        id: '88888888-8888-4888-8888-888888888881',
        serverSeq: '1',
        text: '按截图和日志修复',
      });
      const project = makeTestProject(tmp, { name: '附件测试项目' });
      const card = makeTestCard({
        projectName: project.name,
        title: '带附件的任务',
        body: '见附件',
        priority: 'high',
        attachments,
        attachmentCount: 2,
        events: [ev],
      });

      let poll = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            poll += 1;
            return poll === 1
              ? { events: [ev], nextCursor: '1', hasMore: false }
              : { events: [], nextCursor: '1', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => ev,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        cardDriver,
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID }),
      );

      await loop.init();
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      await loop.stop();

      expect(cardRuns).toHaveLength(1);
      expect(cardRuns[0]?.imagePaths).toEqual([imgFile]);
      expect(cardRuns[0]?.prompt).toContain('mockup.png');
      expect(cardRuns[0]?.prompt).toContain(imgFile);
      expect(cardRuns[0]?.prompt).toContain(logFile);

      // Resumed session receiving a bug screenshot comment passes ONLY the new comment's imagePath
      const bugImgFile = path.join(tmp, 'bug-review.png');
      writeFileSync(bugImgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]));
      const bugEv = makeCommentEvent({
        id: '88888888-8888-4888-8888-888888888882',
        serverSeq: '2',
        text: '@Codex 验收发现这里有 Bug，见截图',
        attachments: [
          makeAttachmentFixture({
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
            eventId: '88888888-8888-4888-8888-888888888882',
            filename: 'bug-review.png',
            mimeType: 'image/png',
            kind: 'image',
            sizeBytes: 5,
            localPath: bugImgFile,
          }),
        ],
      });
      card.events = [ev, bugEv];

      let poll2 = 0;
      const resumedLoop = new AgentLoop(
        {
          events: async () => {
            poll2 += 1;
            return poll2 === 1
              ? { events: [bugEv], nextCursor: '2', hasMore: false }
              : { events: [], nextCursor: '2', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => bugEv,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        cardDriver,
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID }),
      );

      await resumedLoop.init();
      await resumedLoop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      await resumedLoop.stop();

      expect(cardRuns).toHaveLength(2);
      expect(cardRuns[1]?.imagePaths).toEqual([bugImgFile]);
      expect(cardRuns[1]?.prompt).toContain('本次触发评论附带以下 1 个新附件');
      expect(cardRuns[1]?.prompt).toContain(bugImgFile);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('stages read-only attachment copies inside AssistantRunner sandbox and cleans up after run', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-attach-test-'));
    try {
      const imgFile = path.join(tmp, 'mockup.png');
      const logFile = path.join(tmp, 'crash.log');
      writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      writeFileSync(logFile, 'stacktrace line 1\n');

      const now = new Date().toISOString();
      const attachments = [
        makeAttachmentFixture({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
          filename: 'mockup.png',
          mimeType: 'image/png',
          kind: 'image',
          sizeBytes: 4,
          localPath: imgFile,
          createdAt: now,
        }),
        makeAttachmentFixture({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
          filename: 'crash.log',
          mimeType: 'text/plain',
          kind: 'file',
          sizeBytes: 18,
          localPath: logFile,
          createdAt: now,
        }),
      ];

      let stagedImgPath = '';
      let stagedExistedDuringRun = false;
      const assistantRuns: Array<{ prompt: string; imagePaths?: string[] }> = [];
      const assistantDriver = makeTestDriver(async opts => {
        assistantRuns.push({ prompt: opts.prompt, imagePaths: opts.imagePaths });
        stagedImgPath = opts.imagePaths?.[0] ?? '';
        stagedExistedDuringRun = Boolean(stagedImgPath && existsSync(stagedImgPath));
        return makeSuccessResult(
          'codex',
          'sess-asst-att',
          '已看图整理。\n```slate-json\n{"drafts":[{"title":"按截图修复样式","body":"见截图"}]}\n```',
        );
      });

      const runPayload: ClaimedAssistantRunPayload = {
        run: {
          id: '99999999-9999-4999-8999-999999999999',
          projectId: TEST_PROJECT_ID,
          threadId: '77777777-7777-4777-8777-777777777777',
          agentId: TEST_AGENT_ID,
          agentName: 'Codex',
          driver: 'codex',
          kind: 'card_draft',
          preset: null,
          prompt: '按截图建卡',
          options: { includeExistingCards: false, readWorkspace: false, allowMultipleCards: false },
          attachmentIds: attachments.map(a => a.id),
          status: 'running',
          activityText: '',
          sessionId: null,
          result: null,
          appliedActionIds: [],
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        },
        project: makeTestProject('', {
          name: '附件测试项目',
          defaultAgentId: TEST_AGENT_ID,
          parallelMode: 'auto',
          createdAt: now,
        }),
        cards: [],
        agents: [{ id: TEST_AGENT_ID, name: 'Codex', driver: 'codex', online: true, enabled: true }],
        attachments,
      };

      let claimedOnce = false;
      const reported: Array<{ status: string }> = [];
      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            if (claimedOnce) return { claimed: null };
            claimedOnce = true;
            return { claimed: runPayload };
          },
          reportAssistantRunProgress: async (_id, body) => {
            reported.push({ status: body.status });
            return runPayload.run;
          },
        },
        assistantDriver,
        {
          agentId: TEST_AGENT_ID,
          agentName: 'Codex',
          recordsDir: path.join(tmp, 'assistant-records'),
        },
      );

      runner.trigger();
      await new Promise(resolve => setTimeout(resolve, 60));
      await runner.stop();

      expect(assistantRuns).toHaveLength(1);
      expect(stagedExistedDuringRun).toBe(true);
      expect(stagedImgPath).toContain('assistant-sandbox');
      expect(existsSync(stagedImgPath)).toBe(false);
      expect(assistantRuns[0]?.prompt).toContain('mockup.png');
      expect(assistantRuns[0]?.prompt).toContain('crash.log');
      expect(reported.some(r => r.status === 'succeeded')).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
