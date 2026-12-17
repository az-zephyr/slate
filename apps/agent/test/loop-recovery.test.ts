import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProcessingClearInput } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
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
} from './loop-fixtures.js';

describe('AgentLoop interrupt recovery', () => {
  it('clears processing state once after posting recovery comment and coalesces recovered jobs per card', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-loop-recover-'));
    try {
      const cursorFile = path.join(tmp, 'cursor.json');
      const ev1 = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555701',
        serverSeq: '10',
        text: '@Codex 第一条合并消息',
      });
      const ev2 = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555702',
        serverSeq: '11',
        text: '@Codex 第二条合并消息',
      });
      writeFileSync(
        cursorFile,
        JSON.stringify({
          version: 2,
          agentId: TEST_AGENT_ID,
          cursor: '11',
          jobs: [
            { event: ev1, phase: 'running' },
            { event: ev2, phase: 'running' },
          ],
        }),
      );

      const callOrder: string[] = [];
      const comments: Array<{ cardId: string; text: string; relatesTo?: string }> = [];
      const clears: Array<{ cardId: string; body: ProcessingClearInput | undefined }> = [];
      let driverCalls = 0;

      const loop = new AgentLoop(
        {
          events: async () => ({ events: [], nextCursor: '11', hasMore: false }),
          card: async () => makeTestCard({ events: [ev1, ev2] }),
          project: async () => makeTestProject(tmp),
          comment: async (cardId, text, relatesTo) => {
            callOrder.push('comment');
            comments.push({ cardId, text, relatesTo });
            return ev2;
          },
          processing: async () => ({ ok: true }),
          processingClear: async (cardId, body) => {
            callOrder.push('processingClear');
            clears.push({ cardId, body });
            return { ok: true };
          },
        },
        makeTestDriver(async () => {
          driverCalls += 1;
          return makeSuccessResult('codex', 'unused');
        }),
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID, cursorFile }),
      );

      await loop.init();
      const settled = new Promise<void>(resolve => {
        loop.onIdle = () => resolve();
      });
      await loop.tick();
      await settled;
      await loop.stop();

      expect(driverCalls).toBe(0);
      expect(callOrder).toEqual(['comment', 'processingClear']);
      expect(comments).toHaveLength(1);
      expect(comments[0]?.text).toContain('检测到上次执行意外中断');
      expect(comments[0]?.relatesTo).toBe(ev2.id);
      expect(clears).toEqual([
        {
          cardId: TEST_CARD_ID,
          body: {
            eventId: ev2.id,
            outcome: 'stopped',
            summary: '上次执行意外中断，未自动重跑',
          },
        },
      ]);
      expect(loop.state.jobs).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
