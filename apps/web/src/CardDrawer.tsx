import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Archive,
  ArrowRight,
  ArrowRightLeft,
  AtSign,
  Check,
  CheckSquare,
  Copy,
  ExternalLink,
  FileDiff,
  FileText,
  GitBranch,
  History,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  Reply,
  RotateCcw,
  Sparkles,
  Square,
  StopCircle,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  cardStatusLabels,
  driverLabels,
  priorityLabels,
  type AgentInfo,
  type CardDecision,
  type CardDetail,
  type CardEvent,
  type CardOutput,
  type CardRevision,
  type CardStatus,
  type ChecklistItem,
  type OutputPreview,
  type Priority,
  type Project,
} from '@slate/contracts';
import { api } from './api';
import { Select } from './Select';

const STATUS_DOTS: Record<CardStatus, string> = {
  todo: '#2563eb',
  doing: '#ff6b35',
  review: '#eab308',
  done: '#06d6a0',
};

const PRIORITY_DOTS: Record<Priority, string> = {
  high: '#ff5a1f',
  medium: '#2563eb',
  low: '#06d6a0',
};

interface CardDrawerProps {
  cardId: string | null;
  project: Project | null;
  agents: AgentInfo[];
  refreshTick: number;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onSelectCard: (cardId: string) => void;
}

const RESPONSE_LABELS = {
  pending: '等待响应',
  processing: '正在处理',
  responded: '已响应',
} as const;

function formatEventTime(isoStr: string) {
  const d = new Date(isoStr);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function AuditIcon({ type }: { type: CardEvent['type'] }) {
  if (type === 'card_created') return <Sparkles size={12} />;
  if (type === 'status_changed') return <ArrowRightLeft size={12} />;
  if (type === 'card_updated') return <Pencil size={12} />;
  if (type === 'output_added') return <Paperclip size={12} />;
  if (type === 'revision_reverted') return <RotateCcw size={12} />;
  return <StopCircle size={12} />;
}

function formatSnapshotField(snapshot: Record<string, unknown>, field: string): string {
  const val = snapshot[field];
  if (field === 'body') return typeof val === 'string' && val.trim() ? val : '（空）';
  if (field === 'title') return String(val ?? '');
  if (field === 'priority') return priorityLabels[val as Priority] ?? String(val ?? '');
  if (field === 'tags') return Array.isArray(val) && val.length ? val.map(t => `#${t}`).join(' ') : '（无标签）';
  if (field === 'checklist') {
    const list = Array.isArray(val) ? (val as ChecklistItem[]) : [];
    return list.length ? list.map(i => `${i.done ? '[x]' : '[ ]'} ${i.text}`).join('\n') : '（空清单）';
  }
  return JSON.stringify(val ?? '');
}

export function CardDrawer({ cardId, project, agents, refreshTick, onClose, onChanged, onSelectCard }: CardDrawerProps) {
  const [card, setCard] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  // Inline editing states
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingBody, setEditingBody] = useState(false);
  const [bodyDraft, setBodyDraft] = useState('');
  const [newTag, setNewTag] = useState('');
  const [newCheck, setNewCheck] = useState('');
  const [newChildTitle, setNewChildTitle] = useState('');
  const [addingChild, setAddingChild] = useState(false);
  const [preview, setPreview] = useState<OutputPreview | null>(null);

  // Separate Read-Only Audit Modal
  const [auditOpen, setAuditOpen] = useState(false);
  const [openDiffIds, setOpenDiffIds] = useState<Record<string, boolean>>({});
  const [copiedRevId, setCopiedRevId] = useState<string | null>(null);

  // Pending decisions interaction state
  const [selectedOptByDecision, setSelectedOptByDecision] = useState<Record<string, string>>({});
  const [noteByDecision, setNoteByDecision] = useState<Record<string, string>>({});

  // Comment composer + @ mention state
  const [commentText, setCommentText] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<CardEvent | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commentBoxRef = useRef<HTMLFormElement>(null);
  const loadSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const skipNextRefreshLoadRef = useRef(false);
  const skipTitleBlurRef = useRef(false);
  const jumpTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(jumpTimerRef.current), []);

  async function load(id: string, showLoader = false) {
    const seq = ++loadSeqRef.current;
    if (showLoader) {
      setLoading(true);
      setError('');
    }
    try {
      const detail = await api<CardDetail>(`/cards/${id}`);
      if (seq !== loadSeqRef.current) return;
      setCard(detail);
      setSelectedOptByDecision(prev => {
        let changed = false;
        const next = { ...prev };
        for (const d of detail.decisions) {
          if (d.status !== 'pending' || next[d.id] || d.options.length === 0) continue;
          const rec = d.options.find(o => o.recommended) ?? d.options[0];
          if (rec) {
            next[d.id] = rec.id;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setError('');
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载卡片失败');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }

  async function resolveDecision(decision: CardDecision) {
    if (!card) return;
    const optionId = selectedOptByDecision[decision.id];
    const note = (noteByDecision[decision.id] ?? '').trim();
    if (!optionId && !note) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}/decisions/${decision.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          ...(optionId ? { optionId } : {}),
          ...(note ? { note } : {}),
          wakeAgent: true,
        }),
      });
      setNoteByDecision(prev => ({ ...prev, [decision.id]: '' }));
      await load(card.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交确认失败');
    } finally {
      setPending(false);
    }
  }

  async function dismissDecision(decisionId: string) {
    if (!card) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}/decisions/${decisionId}/dismiss`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await load(card.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '忽略失败');
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (!cardId) {
      loadSeqRef.current += 1;
      previewSeqRef.current += 1;
      skipNextRefreshLoadRef.current = false;
      setCard(null);
      setLoading(false);
      setError('');
      return;
    }
    previewSeqRef.current += 1;
    skipNextRefreshLoadRef.current = true;
    skipTitleBlurRef.current = false;
    setCard(prev => (prev?.id === cardId ? prev : null));
    setEditingTitle(false);
    setEditingBody(false);
    setAddingChild(false);
    setNewChildTitle('');
    setPreview(null);
    setAuditOpen(false);
    setReplyTo(null);
    setMentions([]);
    setCommentText('');
    setMentionQuery(null);
    setOpenDiffIds({});
    void load(cardId, true);
  }, [cardId]);

  useEffect(() => {
    if (skipNextRefreshLoadRef.current) {
      skipNextRefreshLoadRef.current = false;
      return;
    }
    if (cardId && !editingBody && !editingTitle) {
      void load(cardId);
    }
  }, [refreshTick, cardId, editingBody, editingTitle]);

  useEffect(() => {
    if (!cardId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (auditOpen) {
        setAuditOpen(false);
        return;
      }
      if (preview) {
        setPreview(null);
        return;
      }
      if (mentionQuery !== null) {
        setMentionQuery(null);
        return;
      }
      if (editingTitle) {
        skipTitleBlurRef.current = true;
        setEditingTitle(false);
        return;
      }
      if (editingBody) {
        setEditingBody(false);
        return;
      }
      if (addingChild) {
        setNewChildTitle('');
        setAddingChild(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cardId, auditOpen, preview, mentionQuery, editingTitle, editingBody, addingChild, onClose]);

  const projectAgents = useMemo(
    () => agents.filter(a => !card || !a.projectId || a.projectId === card.projectId),
    [agents, card],
  );

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return projectAgents.filter(a => a.name.toLowerCase().includes(q) || a.driver.toLowerCase().includes(q));
  }, [projectAgents, mentionQuery]);

  const revisionById = useMemo(() => {
    const map = new Map<string, CardRevision>();
    for (const r of card?.revisions ?? []) map.set(r.id, r);
    return map;
  }, [card]);

  const agentById = useMemo(() => {
    const map = new Map<string, AgentInfo>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const comments = useMemo(
    () => (card?.events ?? []).filter(ev => ev.type === 'comment'),
    [card],
  );

  const auditEvents = useMemo(
    () => (card?.events ?? []).filter(ev => ev.type !== 'comment').slice().reverse(),
    [card],
  );

  if (!cardId) return null;

  async function patchCard(body: Record<string, unknown>) {
    if (!card) return;
    setPending(true);
    setError('');
    try {
      const next = await api<CardDetail>(`/cards/${card.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setCard(next);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新卡片失败');
    } finally {
      setPending(false);
    }
  }

  async function changeStatus(status: CardStatus) {
    if (!card) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      await load(card.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换状态失败');
    } finally {
      setPending(false);
    }
  }

  async function saveTitle() {
    if (!card) return;
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (!trimmed || trimmed === card.title) return;
    await patchCard({ title: trimmed });
  }

  async function saveBody() {
    if (!card) return;
    setEditingBody(false);
    if (bodyDraft === card.body) return;
    await patchCard({ body: bodyDraft });
  }

  async function addTag(e: FormEvent) {
    e.preventDefault();
    if (!card || !newTag.trim()) return;
    const next = [...new Set([...card.tags, newTag.trim()])];
    setNewTag('');
    await patchCard({ tags: next });
  }

  async function removeTag(tag: string) {
    if (!card) return;
    await patchCard({ tags: card.tags.filter(t => t !== tag) });
  }

  async function addChecklistItem(e: FormEvent) {
    e.preventDefault();
    if (!card || !newCheck.trim()) return;
    const next: ChecklistItem[] = [
      ...card.checklist,
      { id: `chk-${Date.now().toString(36)}`, text: newCheck.trim(), done: false, updatedBy: '我' },
    ];
    setNewCheck('');
    await patchCard({ checklist: next });
  }

  async function toggleCheck(id: string) {
    if (!card) return;
    const next = card.checklist.map(item => (item.id === id ? { ...item, done: !item.done, updatedBy: '我' } : item));
    await patchCard({ checklist: next });
  }

  async function removeCheck(id: string) {
    if (!card) return;
    await patchCard({ checklist: card.checklist.filter(item => item.id !== id) });
  }

  async function addChildCard(e: FormEvent) {
    e.preventDefault();
    if (!card || !newChildTitle.trim()) return;
    setPending(true);
    setError('');
    try {
      await api('/cards', {
        method: 'POST',
        body: JSON.stringify({ projectId: card.projectId, parentId: card.id, title: newChildTitle.trim() }),
      });
      setNewChildTitle('');
      setAddingChild(false);
      await load(card.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建子任务失败');
    } finally {
      setPending(false);
    }
  }

  async function openPreview(output: CardOutput) {
    if (!card || !output.path) return;
    const seq = ++previewSeqRef.current;
    setError('');
    try {
      const data = await api<OutputPreview>(`/cards/${card.id}/outputs/${output.id}/preview`);
      if (seq !== previewSeqRef.current) return;
      setPreview(data);
    } catch (err) {
      if (seq !== previewSeqRef.current) return;
      setError(err instanceof Error ? err.message : '无法预览文件');
    }
  }

  async function stopAgent(agentId: string) {
    if (!card) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}/agents/${agentId}/stop`, { method: 'POST', body: JSON.stringify({}) });
      await load(card.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止失败');
    } finally {
      setPending(false);
    }
  }

  async function toggleArchive() {
    if (!card) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}/archive`, { method: 'POST', body: JSON.stringify({ archived: !card.archivedAt }) });
      await onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '归档操作失败');
    } finally {
      setPending(false);
    }
  }

  async function handleDelete() {
    if (!card || !window.confirm(`确定永久删除卡片「${card.title}」吗？`)) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}`, { method: 'DELETE' });
      await onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除卡片失败');
    } finally {
      setPending(false);
    }
  }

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
    if (!card || !commentText.trim()) return;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${card.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          text: commentText.trim(),
          mentions,
          ...(replyTo ? { replyTo: replyTo.id } : {}),
        }),
      });
      setCommentText('');
      setMentions([]);
      setReplyTo(null);
      setMentionQuery(null);
      await load(card.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发表评论失败');
    } finally {
      setPending(false);
    }
  }

  async function copyOldContent(rev: CardRevision, fields: string[]) {
    const text = fields.map(f => formatSnapshotField(rev.beforeSnapshot, f)).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRevId(rev.id);
      window.setTimeout(() => setCopiedRevId(prev => (prev === rev.id ? null : prev)), 1800);
    } catch { /* ignore clipboard failure */ }
  }

  const defaultAgent = project?.defaultAgentId ? agents.find(a => a.id === project.defaultAgentId) : null;
  const routingHint = (() => {
    if (mentions.length > 0) {
      const names = mentions.map(id => agents.find(a => a.id === id)?.name ?? 'Agent').join('、');
      return `发表后将并行唤醒：${names}`;
    }
    if (replyTo && replyTo.actorKind === 'agent') return `回复将唤醒：${replyTo.actorName}`;
    if (!card) return '';
    if (card.participants.length === 1) return `未 @ 指定，将默认唤醒：${card.participants[0]!.agentName}`;
    if (card.participants.length === 0 && defaultAgent) return `未 @ 指定，将唤醒默认主 Agent：${defaultAgent.name}`;
    if (card.participants.length >= 2) return '本卡有多个协作者，未 @ 指定时仅作为公开评论';
    return '输入 @ 可指定唤醒本机 CLI Agent';
  })();

  const checkPercent = card && card.checklistTotal > 0 ? Math.round((card.checklistDone / card.checklistTotal) * 100) : 0;

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <aside className="drawer-panel issue-drawer" role="dialog" aria-modal="true" aria-label="任务卡片详情" onClick={e => e.stopPropagation()}>
        <header className="drawer-header">
          <div className="drawer-header-meta">
            {card && (
              <>
                <Select
                  aria-label="卡片状态"
                  className={`status-select ${card.status}`}
                  value={card.status}
                  disabled={pending}
                  onChange={s => void changeStatus(s)}
                  options={(['todo', 'doing', 'review', 'done'] as const).map(s => ({
                    value: s,
                    label: cardStatusLabels[s],
                    dotColor: STATUS_DOTS[s],
                  }))}
                />
                <Select
                  aria-label="优先级"
                  className="meta-select"
                  value={card.priority}
                  disabled={pending}
                  onChange={p => void patchCard({ priority: p })}
                  options={(['high', 'medium', 'low'] as const).map(p => ({
                    value: p,
                    label: priorityLabels[p],
                    dotColor: PRIORITY_DOTS[p],
                  }))}
                />
                <span className="muted xs">v{card.version} · {card.projectName}</span>
              </>
            )}
          </div>
          <div className="drawer-header-actions">
            {card && (
              <>
                <button
                  type="button"
                  className="btn ghost xs has-tooltip"
                  data-tooltip="跳转到下方评论区"
                  onClick={jumpToCommentBox}
                >
                  <MessageSquare size={14} /> {comments.length > 0 ? comments.length : '评论'}
                </button>
                <button
                  type="button"
                  className={`icon-btn has-tooltip ${auditOpen ? 'active' : ''}`}
                  data-tooltip={`审计记录 (${auditEvents.length})`}
                  aria-label="审计记录"
                  onClick={() => setAuditOpen(true)}
                >
                  <History size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn has-tooltip"
                  data-tooltip={card.archivedAt ? '取消归档' : '归档卡片'}
                  aria-label={card.archivedAt ? '取消归档' : '归档卡片'}
                  disabled={pending}
                  onClick={() => void toggleArchive()}
                >
                  <Archive size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn danger has-tooltip"
                  data-tooltip="删除卡片"
                  aria-label="删除卡片"
                  disabled={pending}
                  onClick={() => void handleDelete()}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              className="icon-btn has-tooltip tooltip-right"
              data-tooltip="关闭 (Esc)"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="issue-scroll">
          {error && <div className="banner danger">{error}</div>}
          {!card ? (
            error && !loading ? (
              <div className="empty-state">
                <p>未能加载卡片详情。</p>
                {cardId && (
                  <button type="button" className="btn ghost xs" onClick={() => void load(cardId, true)}>
                    重试
                  </button>
                )}
              </div>
            ) : (
              <p className="empty-state">加载中…</p>
            )
          ) : (
            <>
              {/* UPPER: Clean Live Task Document */}
              <div className="issue-doc">
                <div className="card-title-block">
                  {card.parentId && (
                    <button type="button" className="text-link xs" onClick={() => onSelectCard(card.parentId!)}>
                      ← 返回父卡片
                    </button>
                  )}
                  {editingTitle ? (
                    <input
                      className="title-input"
                      value={titleDraft}
                      autoFocus
                      onChange={e => setTitleDraft(e.target.value)}
                      onBlur={() => {
                        if (skipTitleBlurRef.current) {
                          skipTitleBlurRef.current = false;
                          return;
                        }
                        void saveTitle();
                      }}
                      onKeyDown={e => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void saveTitle();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          skipTitleBlurRef.current = true;
                          setEditingTitle(false);
                        }
                      }}
                    />
                  ) : (
                    <h2
                      className="editable-title"
                      onClick={() => {
                        skipTitleBlurRef.current = false;
                        setTitleDraft(card.title);
                        setEditingTitle(true);
                      }}
                    >
                      {card.title}
                    </h2>
                  )}
                </div>

                {/* Compact Tags + Quick @ Collaborator Bar */}
                <div className="meta-strip">
                  <div className="tags-bar">
                    <Tag size={12} className="muted" />
                    {card.tags.map(t => (
                      <span key={t} className="tag-chip">
                        {t}
                        <button type="button" className="has-tooltip" data-tooltip="移除标签" onClick={() => void removeTag(t)} aria-label={`移除标签 ${t}`}>×</button>
                      </span>
                    ))}
                    <form className="tag-add-form" onSubmit={e => void addTag(e)}>
                      <input value={newTag} onChange={e => setNewTag(e.target.value)} placeholder="+ 标签" maxLength={40} />
                    </form>
                  </div>

                  {projectAgents.length > 0 && (
                    <div className="collab-strip">
                      <span className="muted xs">指派 / 唤起：</span>
                      {projectAgents.map(a => (
                        <button
                          key={a.id}
                          type="button"
                          className="collab-chip has-tooltip"
                          data-tooltip={`到评论区 @${a.name} (${driverLabels[a.driver]})`}
                          onClick={() => insertMention(a, true)}
                        >
                          <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                          @{a.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Pinned Human Decision Cards (only rendered when pending decisions exist) */}
                {card.decisions.some(d => d.status === 'pending') && (
                  <section className="decisions-stack" aria-label="待你确认的决策">
                    {card.decisions
                      .filter(d => d.status === 'pending')
                      .map(d => {
                        const selectedId = selectedOptByDecision[d.id] ?? '';
                        const note = noteByDecision[d.id] ?? '';
                        const canSubmit = Boolean(selectedId || note.trim());
                        return (
                          <div key={d.id} className="decision-card">
                            <div className="decision-card-head">
                              <div className="decision-card-meta">
                                <span className="decision-pill">待确认</span>
                                <strong>{d.agentName}</strong>
                                <span className={`driver-badge xs ${d.driver}`}>{driverLabels[d.driver]}</span>
                                <time className="muted xs">{formatEventTime(d.createdAt)}</time>
                              </div>
                              <button
                                type="button"
                                className="btn ghost xs"
                                disabled={pending}
                                onClick={() => void dismissDecision(d.id)}
                              >
                                忽略
                              </button>
                            </div>

                            <p className="decision-question">{d.question}</p>
                            {d.context && <p className="decision-context">{d.context}</p>}

                            {d.options.length > 0 && (
                              <div className="decision-options" role="radiogroup" aria-label={d.question}>
                                {d.options.map(opt => {
                                  const active = selectedId === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      role="radio"
                                      aria-checked={active}
                                      className={`decision-option-btn ${active ? 'selected' : ''}`}
                                      onClick={() => setSelectedOptByDecision(prev => ({ ...prev, [d.id]: opt.id }))}
                                    >
                                      <span className="decision-radio" aria-hidden="true" />
                                      <span className="decision-option-body">
                                        <span className="decision-option-title">
                                          <span>{opt.label}</span>
                                          {opt.recommended && <span className="decision-rec-tag">推荐</span>}
                                        </span>
                                        {opt.description && <span className="decision-option-desc">{opt.description}</span>}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            <div className="decision-foot">
                              <input
                                value={note}
                                onChange={e => setNoteByDecision(prev => ({ ...prev, [d.id]: e.target.value }))}
                                onKeyDown={e => {
                                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit && !pending) {
                                    e.preventDefault();
                                    void resolveDecision(d);
                                  }
                                }}
                                placeholder={d.options.length > 0 ? '补充说明（可选）…' : '输入你的决定或回复…'}
                              />
                              <button
                                type="button"
                                className="btn primary small"
                                disabled={pending || !canSubmit}
                                onClick={() => void resolveDecision(d)}
                              >
                                确认并唤醒 @{d.agentName}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </section>
                )}

                {/* Active Parallel Participants (hidden when empty) */}
                {card.participants.length > 0 && (
                  <section className="clean-section">
                    <div className="section-row">
                      <h3>同卡并行协作者 ({card.participants.length})</h3>
                    </div>
                    <div className="participant-list">
                      {card.participants.map(p => (
                        <div key={p.agentId} className={`participant-row ${p.processing ? 'is-running' : ''}`}>
                          <div className="participant-left">
                            <span className={p.processing ? 'pulse-dot' : `dot ${p.state === 'paused' ? 'warning' : 'muted'}`} />
                            <strong>{p.agentName}</strong>
                            <span className={`driver-badge ${p.driver}`}>{driverLabels[p.driver]}</span>
                            <span className="participant-activity">{p.activityText || (p.processing ? '正在执行…' : '空闲')}</span>
                          </div>
                          <div className="participant-right">
                            {p.branch && (
                              <span className="branch-chip has-tooltip" data-tooltip={p.workDir ?? p.branch}>
                                <GitBranch size={11} /> {p.branch}
                              </span>
                            )}
                            {p.processing && (
                              <button
                                type="button"
                                className="btn ghost xs danger has-tooltip tooltip-right"
                                data-tooltip="中止该 Agent 本轮执行"
                                disabled={pending}
                                onClick={() => void stopAgent(p.agentId)}
                              >
                                <StopCircle size={12} /> 停止
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Markdown Document Body */}
                <section className="clean-section">
                  <div className="section-row">
                    <h3>任务文档</h3>
                    {!editingBody && (
                      <button
                        type="button"
                        className="btn ghost xs has-tooltip tooltip-right"
                        data-tooltip="编辑 Markdown 正文"
                        onClick={() => {
                          setBodyDraft(card.body);
                          setEditingBody(true);
                        }}
                      >
                        <Pencil size={12} /> 编辑
                      </button>
                    )}
                  </div>
                  {editingBody ? (
                    <div className="body-editor">
                      <textarea
                        rows={8}
                        value={bodyDraft}
                        autoFocus
                        onChange={e => setBodyDraft(e.target.value)}
                        onKeyDown={e => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingBody(false);
                          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            if (!pending) void saveBody();
                          }
                        }}
                        placeholder="在这里写需求背景、方案设计、验收标准（支持 Markdown，⌘+Enter 保存 / Esc 取消）…"
                      />
                      <div className="form-actions">
                        <button type="button" className="btn ghost small" onClick={() => setEditingBody(false)}>取消</button>
                        <button
                          type="button"
                          className="btn primary small has-tooltip tooltip-right"
                          data-tooltip="保存正文 (⌘+Enter)"
                          disabled={pending}
                          onClick={() => void saveBody()}
                        >
                          <Check size={14} /> 保存正文
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="doc-body"
                      onClick={() => {
                        setBodyDraft(card.body);
                        setEditingBody(true);
                      }}
                    >
                      {card.body ? <pre className="markdown-pre">{card.body}</pre> : <p className="muted">点击补充需求正文，或在下方评论区 @Agent 帮你整理方案…</p>}
                    </div>
                  )}
                </section>

                {/* Checklist with Progress Bar */}
                <section className="clean-section">
                  <div className="section-row">
                    <h3>任务清单</h3>
                    {card.checklistTotal > 0 && (
                      <div className="check-progress">
                        <span className="muted xs">{card.checklistDone}/{card.checklistTotal}</span>
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${checkPercent}%` }} />
                        </div>
                      </div>
                    )}
                  </div>
                  {card.checklist.length > 0 && (
                    <div className="checklist-items">
                      {card.checklist.map(item => (
                        <div key={item.id} className={`check-row ${item.done ? 'done' : ''}`}>
                          <button type="button" className="check-toggle" onClick={() => void toggleCheck(item.id)}>
                            {item.done ? <CheckSquare size={15} className="check-done-icon" /> : <Square size={15} className="muted" />}
                            <span>{item.text}</span>
                          </button>
                          <div className="check-row-meta">
                            {item.updatedBy && <small className="muted xs">{item.updatedBy}</small>}
                            <button
                              type="button"
                              className="icon-btn xs danger check-del has-tooltip tooltip-right"
                              data-tooltip="删除此项"
                              aria-label="删除此项"
                              onClick={() => void removeCheck(item.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <form className="inline-add" onSubmit={e => void addChecklistItem(e)}>
                    <input value={newCheck} onChange={e => setNewCheck(e.target.value)} placeholder="+ 添加任务清单项，回车保存…" />
                  </form>
                </section>

                {/* Compact Sub-cards & Outputs */}
                <section className="clean-section compact-block">
                  <div className="section-row">
                    <h3>子任务卡片 ({card.children.length})</h3>
                    {!addingChild && (
                      <button
                        type="button"
                        className="btn ghost xs has-tooltip tooltip-right"
                        data-tooltip="拆分一张关联子卡片"
                        onClick={() => setAddingChild(true)}
                      >
                        <Plus size={12} /> 拆分
                      </button>
                    )}
                  </div>
                  {card.children.length > 0 && (
                    <div className="subcards-list">
                      {card.children.map(child => (
                        <button key={child.id} type="button" className="subcard-row" onClick={() => onSelectCard(child.id)}>
                          <span className={`status-dot ${child.status}`} />
                          <span className="subcard-title">{child.title}</span>
                          <span className="muted xs">{cardStatusLabels[child.status]}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {addingChild && (
                    <form className="inline-add" onSubmit={e => void addChildCard(e)}>
                      <input
                        autoFocus
                        value={newChildTitle}
                        onChange={e => setNewChildTitle(e.target.value)}
                        onBlur={() => { if (!newChildTitle.trim()) setAddingChild(false); }}
                        onKeyDown={e => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setNewChildTitle('');
                            setAddingChild(false);
                          }
                        }}
                        placeholder="输入子卡片标题，回车创建…"
                      />
                    </form>
                  )}
                </section>

                <section className="clean-section compact-block">
                  <div className="section-row">
                    <h3>产出与交付 ({card.outputs.length})</h3>
                  </div>
                  {card.outputs.length === 0 ? (
                    <p className="muted xs">Agent 通过 <code>slate output</code> 挂载的文件或分支将显示于此。</p>
                  ) : (
                    <div className="outputs-list">
                      {card.outputs.map(out => (
                        <div key={out.id} className="output-card">
                          <div className="output-head">
                            <strong>{out.label}</strong>
                            <span className={`driver-badge ${out.driver ?? 'human'}`}>{out.actorName}</span>
                          </div>
                          {out.summary && <p className="output-summary">{out.summary}</p>}
                          <div className="output-links">
                            {out.branch && <span className="branch-chip"><GitBranch size={11} /> {out.branch}</span>}
                            {out.path && (
                              <button type="button" className="text-link xs" onClick={() => void openPreview(out)}>
                                <FileText size={12} /> 预览：{out.path}
                              </button>
                            )}
                            {out.url && (
                              <a href={out.url} target="_blank" rel="noreferrer" className="text-link xs">
                                <ExternalLink size={12} /> 打开链接
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {preview && (
                    <div className="preview-box">
                      <div className="section-row">
                        <strong>文件预览：{preview.path}{preview.truncated ? '（已截断前 64KB）' : ''}</strong>
                        <button
                          type="button"
                          className="icon-btn xs has-tooltip tooltip-right"
                          data-tooltip="关闭预览 (Esc)"
                          aria-label="关闭预览"
                          onClick={() => setPreview(null)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                      <pre className="preview-code">{preview.content}</pre>
                    </div>
                  )}
                </section>
              </div>

              {/* LOWER: 100% Pure Issue Comments Section (Zero audit log noise) */}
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
                                {mentionNames.map(n => <span key={n} className="mention-chip">@{n}</span>)}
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
                        <button type="button" className="icon-btn xs" onClick={() => setReplyTo(null)} aria-label="取消回复"><X size={11} /></button>
                      </div>
                    )}
                  </div>

                  {mentions.length > 0 && (
                    <div className="selected-mentions">
                      {mentions.map(id => {
                        const ag = agents.find(a => a.id === id);
                        return (
                          <span key={id} className="mention-chip removable">
                            @{ag?.name ?? id.slice(0, 6)}
                            <button type="button" onClick={() => setMentions(prev => prev.filter(x => x !== id))}>×</button>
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
            </>
          )}
        </div>

        {/* Dedicated Read-Only Audit Modal */}
        {auditOpen && card && (
          <div className="audit-modal-overlay" onClick={() => setAuditOpen(false)}>
            <div className="audit-modal" role="dialog" aria-modal="true" aria-label="只读审计记录" onClick={e => e.stopPropagation()}>
              <header className="audit-modal-head">
                <div className="drawer-header-title">
                  <History size={16} />
                  <h3>审计记录</h3>
                  <span className="pill-count">{auditEvents.length}</span>
                  <span className="muted xs">只读追溯 · 最新在前</span>
                </div>
                <button
                  type="button"
                  className="icon-btn has-tooltip tooltip-right"
                  data-tooltip="关闭 (Esc)"
                  aria-label="关闭审计记录"
                  onClick={() => setAuditOpen(false)}
                >
                  <X size={16} />
                </button>
              </header>

              <div className="audit-modal-body">
                {auditEvents.length === 0 ? (
                  <p className="empty-state">暂无审计记录。</p>
                ) : (
                  <div className="audit-timeline">
                    {auditEvents.map(ev => {
                      const revId = typeof ev.data.revisionId === 'string' ? ev.data.revisionId : null;
                      const rev = revId ? revisionById.get(revId) : undefined;
                      const changedFields = Array.isArray(ev.data.changedFields) ? (ev.data.changedFields as string[]) : [];
                      const diffOpen = Boolean(revId && openDiffIds[revId]);
                      const fromStatus = ev.data.fromStatus as CardStatus | undefined;
                      const toStatus = ev.data.toStatus as CardStatus | undefined;
                      const note = typeof ev.data.note === 'string' ? ev.data.note : '';
                      const outLabel = (ev.data.output as { label?: string } | undefined)?.label;

                      return (
                        <div key={ev.id} className="audit-item">
                          <div className="audit-row">
                            <span className={`audit-node ${ev.type}`}>
                              <AuditIcon type={ev.type} />
                            </span>
                            <div className="audit-main">
                              <strong className="audit-actor">{ev.actorName}</strong>
                              {ev.type === 'card_created' && <span className="audit-desc">创建了卡片</span>}
                              {ev.type === 'status_changed' && (
                                <span className="audit-desc status-flow">
                                  {fromStatus && (
                                    <>
                                      <span className={`mini-status ${fromStatus}`}>{cardStatusLabels[fromStatus]}</span>
                                      <ArrowRight size={11} className="muted" />
                                    </>
                                  )}
                                  <span className={`mini-status ${toStatus ?? 'todo'}`}>
                                    {toStatus ? cardStatusLabels[toStatus] : String(ev.data.toStatus)}
                                  </span>
                                  {note && <span className="audit-note">· {note}</span>}
                                </span>
                              )}
                              {ev.type === 'card_updated' && (
                                <span className="audit-desc">{String(ev.data.summary ?? '更新了卡片')}</span>
                              )}
                              {ev.type === 'output_added' && (
                                <span className="audit-desc">
                                  挂载了产出 <strong>「{outLabel ?? ''}」</strong>
                                </span>
                              )}
                              {ev.type === 'revision_reverted' && (
                                <span className="audit-desc">{String(ev.data.summary ?? '恢复了历史版本')}</span>
                              )}
                              {ev.type === 'agent_stop_requested' && (
                                <span className="audit-desc">请求停止 {String(ev.data.agentName ?? 'Agent')}</span>
                              )}
                              {rev && changedFields.length > 0 && (
                                <button
                                  type="button"
                                  className="audit-diff-toggle"
                                  onClick={() => setOpenDiffIds(prev => ({ ...prev, [rev.id]: !prev[rev.id] }))}
                                >
                                  <FileDiff size={11} />
                                  {diffOpen ? '收起差异' : '查看差异'}
                                </button>
                              )}
                            </div>
                            <time className="audit-time">{formatEventTime(ev.createdAt)}</time>
                          </div>

                          {rev && diffOpen && (
                            <div className="audit-diff-box">
                              <div className="audit-diff-head">
                                <span>只读审计快照 · v{rev.version}</span>
                                <button
                                  type="button"
                                  className="btn ghost xs has-tooltip tooltip-right"
                                  data-tooltip="复制修改前的内容以便手动编辑复用"
                                  onClick={() => void copyOldContent(rev, changedFields)}
                                >
                                  {copiedRevId === rev.id ? <><Check size={11} /> 已复制旧版</> : <><Copy size={11} /> 复制旧版</>}
                                </button>
                              </div>
                              <div className="audit-diff-grid">
                                <div className="diff-col before">
                                  <span className="diff-label">修改前</span>
                                  <pre>{changedFields.map(f => formatSnapshotField(rev.beforeSnapshot, f)).join('\n')}</pre>
                                </div>
                                <div className="diff-col after">
                                  <span className="diff-label">修改后</span>
                                  <pre>{changedFields.map(f => formatSnapshotField(rev.afterSnapshot, f)).join('\n')}</pre>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
