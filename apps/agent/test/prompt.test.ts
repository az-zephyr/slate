import type { CardAttachment, CardEvent } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { buildPrompt, MAX_REPLY_QUOTE_CHARS, MAX_TIMELINE_COMMENT_CHARS } from '../src/prompt.js';
import type { SessionBinding } from '../src/sessions.js';
import {
  makeCommentEvent,
  makeTestCard,
  TEST_AGENT_ID,
  TEST_CARD_ID,
  TEST_OTHER_AGENT_ID,
  TEST_PROJECT_ID,
} from './loop-fixtures.js';

const baseWorkspace = {
  workDir: '/tmp/slate-prompt-test',
  branch: null,
  binDir: '/tmp/slate-prompt-test/bin',
  skillPath: '/tmp/slate-prompt-test/SKILL.md',
  runtimeConfigFile: '/tmp/slate-prompt-test/runtime.json',
};

const baseBinding: SessionBinding = {
  sessionId: 'sess-1',
  lastEventId: '55555555-5555-4555-8555-555555555001',
  lastEventSeq: '10',
  workDir: baseWorkspace.workDir,
  updatedAt: '2026-12-17T00:00:00.000Z',
};

function makeAgentEvent(overrides: Partial<CardEvent> & { id: string; serverSeq: string }): CardEvent {
  return {
    projectId: TEST_PROJECT_ID,
    cardId: TEST_CARD_ID,
    type: 'comment',
    actorKind: 'agent',
    actorId: TEST_AGENT_ID,
    actorName: 'Antigravity',
    data: { text: 'Agent 回复' },
    createdAt: '2026-12-17T00:00:00.000Z',
    ...overrides,
  };
}

describe('buildPrompt context optimizations', () => {
  it('filters self-authored events on resume while preserving sibling, human, system-related, and fresh-session history', () => {
    const selfComment = makeAgentEvent({
      id: '55555555-5555-4555-8555-555555555011',
      serverSeq: '11',
      data: { text: '上一轮我自己的超长总结_SELF_ECHO' },
    });
    const selfStatus = makeAgentEvent({
      id: '55555555-5555-4555-8555-555555555012',
      serverSeq: '12',
      type: 'status_changed',
      data: { fromStatus: 'doing', toStatus: 'review' },
    });
    const selfDecision = makeAgentEvent({
      id: '55555555-5555-4555-8555-555555555013',
      serverSeq: '13',
      type: 'decision_created',
      data: { question: '自发决策回声' },
    });
    const triggerEv = makeCommentEvent({
      id: '55555555-5555-4555-8555-555555555014',
      serverSeq: '14',
      text: '继续改下一项',
    });

    // Only self events between lastEventSeq and trigger -> omit delta section completely
    const resumeOnlySelf = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [selfComment, selfStatus, selfDecision, triggerEv] }),
      event: triggerEv,
      workspace: baseWorkspace,
      binding: baseBinding,
    });
    expect(resumeOnlySelf).not.toContain('## 期间动态');
    expect(resumeOnlySelf).not.toContain('SELF_ECHO');
    expect(resumeOnlySelf).not.toContain('自发决策回声');

    // Sibling agent event, human event, and loop-injected error notice (relatesTo) must remain
    const siblingComment = makeAgentEvent({
      id: '55555555-5555-4555-8555-555555555015',
      serverSeq: '15',
      actorId: TEST_OTHER_AGENT_ID,
      actorName: 'Codex',
      data: { text: '并行伙伴的评审意见' },
    });
    const loopStopNotice = makeAgentEvent({
      id: '55555555-5555-4555-8555-555555555016',
      serverSeq: '16',
      data: { text: '已停止本轮执行', relatesTo: baseBinding.lastEventId },
    });
    const resumeMixed = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [selfComment, siblingComment, loopStopNotice, triggerEv] }),
      event: triggerEv,
      workspace: baseWorkspace,
      binding: baseBinding,
    });
    expect(resumeMixed).toContain('## 期间动态');
    expect(resumeMixed).not.toContain('SELF_ECHO');
    expect(resumeMixed).toContain('Codex：并行伙伴的评审意见 [#15]');
    expect(resumeMixed).toContain('Antigravity：已停止本轮执行 [#16]');

    // Fresh session (no binding) keeps self history so new CLI session has full context
    const fresh = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [selfComment, triggerEv] }),
      event: triggerEv,
      workspace: baseWorkspace,
    });
    expect(fresh).toContain('## 最近动态');
    expect(fresh).toContain('SELF_ECHO');
  });

  it('injects replyTo quote, thread root context, attachment fallback, and out-of-window hint', () => {
    const rootComment = makeCommentEvent({
      id: '55555555-5555-4555-8555-555555555101',
      serverSeq: '20',
      text: '卡片底部操作栏太挤了，需要重新调整按钮间距',
    });
    const longReplyText = '甲'.repeat(MAX_REPLY_QUOTE_CHARS + 40);
    const midReply = makeAgentEvent({
      id: '55555555-5555-4555-8555-555555555102',
      serverSeq: '25',
      data: { text: longReplyText, replyTo: rootComment.id },
    });
    const triggerReply: CardEvent = {
      ...makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555103',
        serverSeq: '26',
        text: '这里间距再缩 2px',
      }),
      data: { text: '这里间距再缩 2px', replyTo: midReply.id, targetActorIds: [TEST_AGENT_ID] },
    };

    const prompt = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [rootComment, midReply, triggerReply] }),
      event: triggerReply,
      workspace: baseWorkspace,
    });
    expect(prompt).toContain('这里间距再缩 2px\n> 回复 #25（Antigravity）：');
    expect(prompt).toContain(`原文共 ${longReplyText.length} 字`);
    expect(prompt).toContain('slate events 24 1');
    expect(prompt).toContain('> 所属主题 #20（用户）：卡片底部操作栏太挤了，需要重新调整按钮间距');
    expect(prompt).toContain('- Antigravity（回复 #20）：');

    // Coalesced triggers: one replies to attachment-only comment, one replies to out-of-window comment
    const imgAtt: CardAttachment = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa201',
      projectId: TEST_PROJECT_ID,
      cardId: TEST_CARD_ID,
      filename: 'spacing.png',
      kind: 'image',
      mimeType: 'image/png',
      sizeBytes: 1024,
      localPath: '/tmp/spacing.png',
      url: '/v1/attachments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa201/content',
      uploadedByKind: 'human',
      uploadedByName: '我',
      createdAt: '2026-12-17T00:00:00.000Z',
    };
    const attOnlyComment = makeCommentEvent({
      id: '55555555-5555-4555-8555-555555555104',
      serverSeq: '27',
      text: '',
      attachments: [imgAtt],
    });
    const coalesced1: CardEvent = {
      ...makeCommentEvent({ id: '55555555-5555-4555-8555-555555555105', serverSeq: '28', text: '按这张图调' }),
      data: { text: '按这张图调', replyTo: attOnlyComment.id, targetActorIds: [TEST_AGENT_ID] },
    };
    const missingReplyId = '55555555-5555-4555-8555-555555555999';
    const coalesced2: CardEvent = {
      ...makeCommentEvent({ id: '55555555-5555-4555-8555-555555555106', serverSeq: '29', text: '顺便看下那条老评论' }),
      data: { text: '顺便看下那条老评论', replyTo: missingReplyId, targetActorIds: [TEST_AGENT_ID] },
    };

    const coalescedPrompt = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [attOnlyComment, coalesced1, coalesced2] }),
      event: coalesced2,
      coalescedEvents: [coalesced1, coalesced2],
      workspace: baseWorkspace,
      binding: baseBinding,
    });
    expect(coalescedPrompt).toContain('1. 按这张图调 [#28]\n   > 回复 #27（用户）：发送了附件：spacing.png');
    expect(coalescedPrompt).toContain(
      `2. 顺便看下那条老评论 [#29]\n   > 回复较早评论（id=${missingReplyId}，已超出最近动态窗口；需要原文可运行 \`slate events\` 查询）`,
    );
  });

  it('truncates oversized historical timeline comments while preserving exact-limit and trigger comments in full', () => {
    const exactLimitText = 'E'.repeat(MAX_TIMELINE_COMMENT_CHARS);
    const oversizedHistoryText = `${'H'.repeat(MAX_TIMELINE_COMMENT_CHARS)}TAIL_SHOULD_CLIP`;
    const oversizedTriggerText = `${'T'.repeat(MAX_TIMELINE_COMMENT_CHARS)}TRIGGER_MUST_STAY_FULL`;

    const exactEv = makeCommentEvent({
      id: '55555555-5555-4555-8555-555555555201',
      serverSeq: '30',
      text: exactLimitText,
    });
    const longHistoryEv = makeCommentEvent({
      id: '55555555-5555-4555-8555-555555555202',
      serverSeq: '31',
      text: oversizedHistoryText,
    });
    const longTriggerEv = makeCommentEvent({
      id: '55555555-5555-4555-8555-555555555203',
      serverSeq: '32',
      text: oversizedTriggerText,
    });

    const fresh = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [exactEv, longHistoryEv, longTriggerEv] }),
      event: longTriggerEv,
      workspace: baseWorkspace,
    });
    expect(fresh).toContain(oversizedTriggerText);
    expect(fresh).toContain(`- 用户：${exactLimitText} [#30]`);
    expect(fresh).not.toContain('TAIL_SHOULD_CLIP');
    expect(fresh).toContain(
      `…（已截断，原文共 ${oversizedHistoryText.length} 字；完整内容可运行 \`slate events 30 1\` 查看） [#31]`,
    );

    // Resume delta timeline also truncates oversized comments
    const resume = buildPrompt({
      agentName: 'Antigravity',
      driver: 'antigravity',
      agentId: TEST_AGENT_ID,
      card: makeTestCard({ events: [longHistoryEv, longTriggerEv] }),
      event: longTriggerEv,
      workspace: baseWorkspace,
      binding: { ...baseBinding, lastEventSeq: '29' },
    });
    expect(resume).toContain('## 期间动态');
    expect(resume).not.toContain('TAIL_SHOULD_CLIP');
    expect(resume).toContain('slate events 30 1');
  });
});
