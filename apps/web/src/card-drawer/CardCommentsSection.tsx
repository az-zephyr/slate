import { type AgentInfo, type CardDetail, type CardEvent, driverLabels } from '@slate/contracts';
import { AtSign, Reply, X } from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { formatEventTime } from './utils';

const RESPONSE_LABELS = {
  pending: '等待响应',
  processing: '正在处理',
  responded: '已响应',
} as const;

export interface CardCommentsHandle {
  jumpToComposer: () => void;
  insertMention: (agent: AgentInfo, scroll?: boolean) => void;
  dismissMentionPopover: () => boolean;
}

interface CardCommentsSectionProps {
  ref?: Ref<CardCommentsHandle>;
  comments: CardEvent[];
  participants: CardDetail['participants'];
  agents: AgentInfo[];
  projectAgents: AgentInfo[];
  defaultAgent: AgentInfo | null;
  pending: boolean;
  onSubmitComment: (payload: { text: string; mentions: string[]; replyTo?: string }) => Promise<boolean>;
}

/**
 * Pure issue comments feed and composer with isolated @-mention popover,
 * reply target, and draft text state.
 */
export function CardCommentsSection({
  ref,
  comments,
  participants,
  agents,
  projectAgents,
  defaultAgent,
  pending,
  onSubmitComment,
}: CardCommentsSectionProps) {
  const [commentText, setCommentText] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<CardEvent | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commentBoxRef = useRef<HTMLFormElement>(null);
  const jumpTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(jumpTimerRef.current), []);

  const agentById = useMemo(() => {
    const map = new Map<string, AgentInfo>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return projectAgents.filter(a => a.name.toLowerCase().includes(q) || a.driver.toLowerCase().includes(q));
  }, [projectAgents, mentionQuery]);

  function jumpToCommentBox() {
    commentBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = window.setTimeout(() => textareaRef.current?.focus(), 200);
  }

  function insertMention(agent: AgentInfo, scroll = false) {
    setMentions(prev => (prev.includes(agent.id) ? prev : [...prev, agent.id]));
    if (mentionQuery !== null) {
      setCommentText(prev => prev.replace(/@[^\s@]*$/, `@${agent.name} `));
    } else if (!commentText.includes(`@${agent.name}`)) {
      setCommentText(prev => `${prev ? `${prev} ` : ''}@${agent.name} `);
    }
    setMentionQuery(null);
    setMentionIdx(0);
    if (scroll) jumpToCommentBox();
    else textareaRef.current?.focus();
  }

  useImperativeHandle(ref, () => ({
    jumpToComposer: jumpToCommentBox,
    insertMention,
    dismissMentionPopover: () => {
      if (mentionQuery === null) return false;
      setMentionQuery(null);
      return true;
    },
  }));

  function handleComposerChange(val: string) {
    setCommentText(val);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(val);
    if (match) {
      setMentionQuery(match[1]!);
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (mentionQuery !== null && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx(i => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx(i => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionCandidates[mentionIdx] ?? mentionCandidates[0];
        if (chosen) insertMention(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMentionQuery(null);
        return;
      }
    } else if (mentionQuery !== null && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setMentionQuery(null);
      return;
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void sendComment();
    }
  }

  async function sendComment(e?: FormEvent) {
    e?.preventDefault();
    const text = commentText.trim();
    if (!text) return;
    const ok = await onSubmitComment({
      text,
      mentions,
      ...(replyTo ? { replyTo: replyTo.id } : {}),
    });
    if (ok) {
      setCommentText('');
      setMentions([]);
      setReplyTo(null);
      setMentionQuery(null);
    }
  }

  const routingHint = (() => {
    if (mentions.length > 0) {
      const names = mentions.map(id => agentById.get(id)?.name ?? 'Agent').join('、');
      return `发表后将并行唤醒：${names}`;
    }
    if (replyTo && replyTo.actorKind === 'agent') return `回复将唤醒：${replyTo.actorName}`;
    if (participants.length === 1) return `未 @ 指定，将默认唤醒：${participants[0]!.agentName}`;
    if (participants.length === 0 && defaultAgent) return `未 @ 指定，将唤醒默认主 Agent：${defaultAgent.name}`;
    if (participants.length >= 2) return '本卡有多个协作者，未 @ 指定时仅作为公开评论';
    return '输入 @ 可指定唤醒本机 CLI Agent';
  })();

  return (
    <section className="issue-comments-area" aria-label="评论区">
      <div className="issue-comments-head">
        <h3>评论 ({comments.length})</h3>
      </div>

      {comments.length === 0 ? (
        <p className="muted xs" style={{ margin: '2px 0 8px' }}>
          还没有评论。在下方留言评审意见，或输入 <code>@Agent</code> 唤起并行执行。
        </p>
      ) : (
        <div className="pure-comments-list">
          {comments.map(ev => {
            const mentionNames = Array.isArray(ev.data.mentionNames) ? (ev.data.mentionNames as string[]) : [];
            const driver = ev.actorKind === 'agent' ? agentById.get(ev.actorId)?.driver : undefined;
            return (
              <article key={ev.id} className={`issue-comment-card ${ev.actorKind}`}>
                <header className="issue-comment-head">
                  <div className="issue-comment-author">
                    <strong>{ev.actorName}</strong>
                    {driver && <span className={`driver-badge xs ${driver}`}>{driverLabels[driver]}</span>}
                    <time className="muted xs">评论于 {formatEventTime(ev.createdAt)}</time>
                  </div>
                  {ev.actorKind === 'agent' && (
                    <button
                      type="button"
                      className="reply-btn has-tooltip tooltip-right"
                      data-tooltip={`定向回复 ${ev.actorName}`}
                      onClick={() => {
                        setReplyTo(ev);
                        jumpToCommentBox();
                      }}
                    >
                      <Reply size={12} /> 回复
                    </button>
                  )}
                </header>
                <div className="issue-comment-body">
                  {mentionNames.length > 0 && (
                    <div className="mention-chips">
                      {mentionNames.map(n => (
                        <span key={n} className="mention-chip">
                          @{n}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="event-text">{String(ev.data.text ?? '')}</p>
                  {ev.responses && ev.responses.length > 0 && (
                    <div className="response-pills">
                      {ev.responses.map(r => (
                        <span key={r.agentId} className={`resp-pill ${r.status}`}>
                          {r.agentName} · {RESPONSE_LABELS[r.status]}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* In-Flow Issue Comment Composer */}
      <form ref={commentBoxRef} className="issue-composer" onSubmit={e => void sendComment(e)}>
        <div className="issue-composer-head">
          <span>添加评论</span>
          {replyTo && (
            <div className="reply-pill">
              <span>回复 {replyTo.actorName}</span>
              <button type="button" className="icon-btn xs" onClick={() => setReplyTo(null)} aria-label="取消回复">
                <X size={11} />
              </button>
            </div>
          )}
        </div>

        {mentions.length > 0 && (
          <div className="selected-mentions">
            {mentions.map(id => {
              const ag = agentById.get(id);
              return (
                <span key={id} className="mention-chip removable">
                  @{ag?.name ?? id.slice(0, 6)}
                  <button type="button" onClick={() => setMentions(prev => prev.filter(x => x !== id))}>
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}

        <div className="composer-input-wrap">
          {mentionQuery !== null && mentionCandidates.length > 0 && (
            <div className="mention-popover" role="listbox" aria-label="选择要 @ 的 Agent">
              {mentionCandidates.map((a, idx) => (
                <button
                  key={a.id}
                  type="button"
                  className={`mention-option ${idx === mentionIdx ? 'active' : ''}`}
                  onMouseDown={e => {
                    e.preventDefault();
                    insertMention(a);
                  }}
                >
                  <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                  <strong>{a.name}</strong>
                  <span className={`driver-badge ${a.driver}`}>{driverLabels[a.driver]}</span>
                  <span className="muted xs">{a.online ? (a.activeCards.length ? '忙碌中' : '空闲') : '离线'}</span>
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={textareaRef}
            rows={3}
            value={commentText}
            onChange={e => handleComposerChange(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder="写下你的评论、评审意见，或输入 @ 指定某个/多个 Agent 并行执行（⌘+Enter 发表）…"
            disabled={pending}
          />
        </div>

        <div className="composer-footer">
          <div className="composer-hint">
            <button
              type="button"
              className="btn ghost xs has-tooltip"
              data-tooltip="插入 @Agent 唤起执行"
              onClick={() => {
                setMentionQuery('');
                textareaRef.current?.focus();
              }}
            >
              <AtSign size={12} /> 提及 Agent
            </button>
            <span className="muted xs">{routingHint}</span>
          </div>
          <button type="submit" className="btn primary small" disabled={pending || !commentText.trim()}>
            发表评论
          </button>
        </div>
      </form>
    </section>
  );
}
