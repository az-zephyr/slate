import {
  type AgentInfo,
  type CardAttachment,
  type CardDetail,
  type CardEvent,
  type CardOutput,
  type CardRunStepStreamEvent,
  type CardStatus,
  type ChecklistItem,
  cardStatusLabels,
  driverLabels,
  type OutputPreview,
  type Priority,
  type Project,
  priorityLabels,
} from '@slate/contracts';
import {
  Archive,
  Check,
  CheckSquare,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  GitBranch,
  History,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Square,
  StopCircle,
  Tag,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { type ClipboardEvent, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, revealAttachment, revealCardOutput } from './api';
import { extractClipboardFiles, formatFileSize, isTextPreviewableAttachment } from './attachments-utils';
import { ActorMark, DriverGlyph, shouldShowDriverBadge } from './BrandMarks';
import { ConfirmDialog } from './ConfirmDialog';
import { type CardAttachmentsHandle, CardAttachmentsSection } from './card-drawer/CardAttachmentsSection';
import { CardAuditModal } from './card-drawer/CardAuditModal';
import { type CardCommentsHandle, CardCommentsSection } from './card-drawer/CardCommentsSection';
import { CardDecisionsSection } from './card-drawer/CardDecisionsSection';
import { CardRunHistorySection } from './card-drawer/CardRunHistorySection';
import { OutputPreviewModal } from './card-drawer/OutputPreviewModal';
import { getEffectiveDefaultAgent } from './card-drawer/utils';
import { MarkdownContent } from './MarkdownContent';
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
  subscribeRunSteps: (listener: (event: CardRunStepStreamEvent) => void) => () => void;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onSelectCard: (cardId: string) => void;
}

export function CardDrawer({
  cardId,
  project,
  agents,
  refreshTick,
  subscribeRunSteps,
  onClose,
  onChanged,
  onSelectCard,
}: CardDrawerProps) {
  const [card, setCard] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  // Inline editing states
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [titleError, setTitleError] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [editingBody, setEditingBody] = useState(false);
  const [bodyDraft, setBodyDraft] = useState('');
  const [bodyError, setBodyError] = useState('');
  const [savingBody, setSavingBody] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [tagError, setTagError] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [newCheck, setNewCheck] = useState('');
  const [checklistError, setChecklistError] = useState('');
  const [addingCheck, setAddingCheck] = useState(false);
  const [newChildTitle, setNewChildTitle] = useState('');
  const [childError, setChildError] = useState('');
  const [addingChild, setAddingChild] = useState(false);
  const [submittingChild, setSubmittingChild] = useState(false);
  const [preview, setPreview] = useState<OutputPreview | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [revealingOutputId, setRevealingOutputId] = useState<string | null>(null);
  const [outputLightbox, setOutputLightbox] = useState<CardAttachment | null>(null);
  const [outputLightboxError, setOutputLightboxError] = useState('');
  const [copiedLightboxPath, setCopiedLightboxPath] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const attachmentsRef = useRef<CardAttachmentsHandle>(null);
  const commentsRef = useRef<CardCommentsHandle>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const checklistInputRef = useRef<HTMLInputElement>(null);
  const lightboxCopyTimerRef = useRef<number | undefined>(undefined);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const lastRefreshTickRef = useRef(refreshTick);
  const skipTitleBlurRef = useRef(false);
  const savingTitleRef = useRef(false);
  const savingBodyRef = useRef(false);

  const load = useCallback(async (id: string, showLoader = false) => {
    const seq = ++loadSeqRef.current;
    if (showLoader) {
      setLoading(true);
      setError('');
    }
    try {
      const detail = await api<CardDetail>(`/cards/${id}`);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setCard(detail);
      setError('');
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载卡片失败');
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  async function runCardMutation(
    action: (targetCardId: string) => Promise<void>,
    fallbackMessage: string,
    options?: { onError?: (message: string) => void },
  ): Promise<boolean> {
    if (!card) return false;
    const targetCardId = card.id;
    setPending(true);
    if (!options?.onError) setError('');
    try {
      await action(targetCardId);
      if (mountedRef.current) await load(targetCardId);
      await onChanged();
      return mountedRef.current;
    } catch (err) {
      if (mountedRef.current) {
        const message = err instanceof Error ? err.message : fallbackMessage;
        if (options?.onError) options.onError(message);
        else setError(message);
      }
      return false;
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    if (cardId) void load(cardId, true);
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      previewSeqRef.current += 1;
      window.clearTimeout(lightboxCopyTimerRef.current);
    };
  }, [cardId, load]);

  useEffect(() => {
    if (lastRefreshTickRef.current === refreshTick) return;
    if (!cardId || editingBody || editingTitle) return;
    lastRefreshTickRef.current = refreshTick;
    void load(cardId);
  }, [refreshTick, cardId, editingBody, editingTitle, load]);

  useEffect(() => {
    if (!cardId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (outputLightbox) {
        setOutputLightbox(null);
        setOutputLightboxError('');
        return;
      }
      if (attachmentsRef.current?.dismissLightbox() || commentsRef.current?.dismissLightbox()) {
        return;
      }
      if (auditOpen) {
        setAuditOpen(false);
        return;
      }
      if (preview) {
        setPreview(null);
        return;
      }
      if (commentsRef.current?.dismissMentionPopover()) {
        return;
      }
      if (editingTitle) {
        if (!savingTitle) {
          skipTitleBlurRef.current = true;
          setTitleError('');
          setEditingTitle(false);
        }
        return;
      }
      if (editingBody) {
        if (!savingBody) {
          setBodyError('');
          setEditingBody(false);
        }
        return;
      }
      if (addingChild) {
        if (!submittingChild) {
          setNewChildTitle('');
          setChildError('');
          setAddingChild(false);
        }
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    cardId,
    outputLightbox,
    auditOpen,
    preview,
    editingTitle,
    savingTitle,
    editingBody,
    savingBody,
    addingChild,
    submittingChild,
    onClose,
  ]);

  const projectAgents = useMemo(
    () => agents.filter(a => !card || !a.projectId || a.projectId === card.projectId),
    [agents, card],
  );

  const enabledProjectAgents = useMemo(() => projectAgents.filter(a => a.enabled), [projectAgents]);

  const defaultAgent = useMemo(
    () => (project?.defaultAgentId ? (agents.find(a => a.id === project.defaultAgentId) ?? null) : null),
    [project?.defaultAgentId, agents],
  );

  const cardDefaultAgent = useMemo(
    () => (card?.defaultAgentId ? (agents.find(a => a.id === card.defaultAgentId) ?? null) : null),
    [card?.defaultAgentId, agents],
  );

  const selectableDefaultAgents = useMemo(() => {
    if (!cardDefaultAgent || cardDefaultAgent.enabled) return enabledProjectAgents;
    if (enabledProjectAgents.some(a => a.id === cardDefaultAgent.id)) return enabledProjectAgents;
    return [...enabledProjectAgents, cardDefaultAgent];
  }, [enabledProjectAgents, cardDefaultAgent]);

  const effectiveDefaultAgent = card ? getEffectiveDefaultAgent(cardDefaultAgent, defaultAgent, card.projectId) : null;

  const { comments, auditEvents } = useMemo(() => {
    const commentList: CardEvent[] = [];
    const auditList: CardEvent[] = [];
    for (const ev of card?.events ?? []) {
      if (ev.type === 'comment') commentList.push(ev);
      else auditList.push(ev);
    }
    auditList.reverse();
    return { comments: commentList, auditEvents: auditList };
  }, [card]);

  if (!cardId) return null;

  async function patchCard(
    body: Record<string, unknown>,
    options?: { onError?: (message: string) => void },
  ): Promise<boolean> {
    if (!card) return false;
    const targetCardId = card.id;
    setPending(true);
    if (!options?.onError) setError('');
    try {
      const next = await api<CardDetail>(`/cards/${targetCardId}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (mountedRef.current) {
        loadSeqRef.current += 1;
        setCard(next);
      }
      await onChanged();
      return mountedRef.current;
    } catch (err) {
      if (mountedRef.current) {
        const message = err instanceof Error ? err.message : '更新卡片失败';
        if (options?.onError) options.onError(message);
        else setError(message);
      }
      return false;
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  function changeStatus(status: CardStatus) {
    return runCardMutation(
      id => api(`/cards/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }).then(() => undefined),
      '切换状态失败',
    );
  }

  function resolveDecision(decisionId: string, payload: { optionId?: string; note?: string }) {
    return runCardMutation(
      id =>
        api(`/cards/${id}/decisions/${decisionId}/resolve`, {
          method: 'POST',
          body: JSON.stringify({ ...payload, wakeAgent: true }),
        }).then(() => undefined),
      '提交确认失败',
    );
  }

  async function dismissDecision(decisionId: string) {
    await runCardMutation(
      id =>
        api(`/cards/${id}/decisions/${decisionId}/dismiss`, {
          method: 'POST',
          body: JSON.stringify({}),
        }).then(() => undefined),
      '忽略失败',
    );
  }

  function submitComment(payload: { text: string; mentions: string[]; attachmentIds?: string[]; replyTo?: string }) {
    return runCardMutation(
      id =>
        api(`/cards/${id}/comments`, {
          method: 'POST',
          body: JSON.stringify(payload),
        }).then(() => undefined),
      '发表评论失败',
    );
  }

  async function saveTitle() {
    if (!card || pending || savingTitleRef.current) return;
    const title = titleDraft.trim();
    if (!title || title === card.title) {
      setTitleError('');
      setEditingTitle(false);
      return;
    }
    savingTitleRef.current = true;
    setSavingTitle(true);
    setTitleError('');
    try {
      const ok = await patchCard({ title }, { onError: message => setTitleError(message || '更新标题失败') });
      if (ok && mountedRef.current) {
        setTitleError('');
        setEditingTitle(false);
      }
    } finally {
      savingTitleRef.current = false;
      if (mountedRef.current) setSavingTitle(false);
    }
  }

  async function saveBody() {
    if (!card || pending || savingBodyRef.current) return;
    if (bodyDraft === card.body) {
      setBodyError('');
      setEditingBody(false);
      return;
    }
    savingBodyRef.current = true;
    setSavingBody(true);
    setBodyError('');
    try {
      const ok = await patchCard({ body: bodyDraft }, { onError: message => setBodyError(message || '保存正文失败') });
      if (ok && mountedRef.current) {
        setBodyError('');
        setEditingBody(false);
      }
    } finally {
      savingBodyRef.current = false;
      if (mountedRef.current) setSavingBody(false);
    }
  }

  async function addTag(e: FormEvent) {
    e.preventDefault();
    if (!card || pending) return;
    const tag = newTag.trim();
    if (!tag) return;
    if (card.tags.includes(tag)) {
      setTagError(`标签「${tag}」已存在`);
      return;
    }
    setTagError('');
    setAddingTag(true);
    try {
      const ok = await patchCard(
        { tags: [...card.tags, tag] },
        { onError: message => setTagError(message || '添加标签失败') },
      );
      if (ok && mountedRef.current) {
        setNewTag('');
        requestAnimationFrame(() => tagInputRef.current?.focus());
      }
    } finally {
      if (mountedRef.current) setAddingTag(false);
    }
  }

  async function removeTag(tag: string) {
    if (!card || pending) return;
    setTagError('');
    await patchCard(
      { tags: card.tags.filter(t => t !== tag) },
      { onError: message => setTagError(message || '移除标签失败') },
    );
  }

  async function addChecklistItem(e: FormEvent) {
    e.preventDefault();
    if (!card || pending) return;
    const text = newCheck.trim();
    if (!text) return;
    setChecklistError('');
    setAddingCheck(true);
    const id = `chk-${crypto.randomUUID().slice(0, 12)}`;
    const next: ChecklistItem[] = [...card.checklist, { id, text, done: false, updatedBy: '我' }];
    try {
      const ok = await patchCard(
        { checklist: next },
        { onError: message => setChecklistError(message || '添加清单项失败') },
      );
      if (ok && mountedRef.current) {
        setNewCheck('');
        requestAnimationFrame(() => checklistInputRef.current?.focus());
      }
    } finally {
      if (mountedRef.current) setAddingCheck(false);
    }
  }

  async function toggleCheck(id: string) {
    if (!card || pending) return;
    setChecklistError('');
    const next = card.checklist.map(item => (item.id === id ? { ...item, done: !item.done, updatedBy: '我' } : item));
    await patchCard({ checklist: next }, { onError: message => setChecklistError(message || '更新清单项状态失败') });
  }

  async function removeCheck(id: string) {
    if (!card || pending) return;
    setChecklistError('');
    await patchCard(
      { checklist: card.checklist.filter(item => item.id !== id) },
      { onError: message => setChecklistError(message || '删除清单项失败') },
    );
  }

  async function addChildCard(e: FormEvent) {
    e.preventDefault();
    if (!card || pending) return;
    const title = newChildTitle.trim();
    if (!title) return;
    const projectId = card.projectId;
    setChildError('');
    setSubmittingChild(true);
    try {
      const ok = await runCardMutation(
        async id => {
          await api('/cards', {
            method: 'POST',
            body: JSON.stringify({ projectId, parentId: id, title }),
          });
        },
        '创建子任务失败',
        { onError: message => setChildError(message || '创建子任务失败') },
      );
      if (ok && mountedRef.current) {
        setNewChildTitle('');
        setChildError('');
        setAddingChild(false);
      }
    } finally {
      if (mountedRef.current) setSubmittingChild(false);
    }
  }

  async function openPreview(output: CardOutput) {
    if (!card || (!output.path && !output.attachmentId)) return;
    const seq = ++previewSeqRef.current;
    setPreviewLoadingId(output.id);
    setError('');
    try {
      const data = await api<OutputPreview>(`/cards/${card.id}/outputs/${output.id}/preview`);
      if (!mountedRef.current || seq !== previewSeqRef.current) return;
      setPreview(data);
    } catch (err) {
      if (!mountedRef.current || seq !== previewSeqRef.current) return;
      setError(err instanceof Error ? err.message : '无法预览文件');
    } finally {
      if (mountedRef.current && seq === previewSeqRef.current) {
        setPreviewLoadingId(null);
      }
    }
  }

  async function revealOutputStrict(output: CardOutput) {
    if (!card) return;
    if (output.attachment) {
      await revealAttachment(output.attachment.id);
      return;
    }
    if (output.path) {
      await revealCardOutput(card.id, output.id);
    }
  }

  async function handleRevealOutput(output: CardOutput) {
    if (!card || revealingOutputId === output.id) return;
    setRevealingOutputId(output.id);
    setError('');
    try {
      await revealOutputStrict(output);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '无法在访达中显示该文件');
      }
    } finally {
      if (mountedRef.current) {
        setRevealingOutputId(prev => (prev === output.id ? null : prev));
      }
    }
  }

  async function handleRevealOutputLightbox(att: CardAttachment) {
    if (revealingOutputId === att.id) return;
    setRevealingOutputId(att.id);
    setOutputLightboxError('');
    try {
      await revealAttachment(att.id);
    } catch (err) {
      if (mountedRef.current) {
        setOutputLightboxError(err instanceof Error ? err.message : '无法在访达中显示该文件');
      }
    } finally {
      if (mountedRef.current) {
        setRevealingOutputId(prev => (prev === att.id ? null : prev));
      }
    }
  }

  async function copyOutputLightboxPath(att: CardAttachment) {
    try {
      await navigator.clipboard.writeText(att.localPath);
      setCopiedLightboxPath(true);
      window.clearTimeout(lightboxCopyTimerRef.current);
      lightboxCopyTimerRef.current = window.setTimeout(() => setCopiedLightboxPath(false), 1800);
    } catch {
      /* ignore clipboard failure */
    }
  }

  async function stopAgent(agentId: string) {
    await runCardMutation(
      id =>
        api(`/cards/${id}/agents/${agentId}/stop`, { method: 'POST', body: JSON.stringify({}) }).then(() => undefined),
      '停止失败',
    );
  }

  async function toggleArchive() {
    if (!card) return;
    const targetCardId = card.id;
    const archived = !card.archivedAt;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${targetCardId}/archive`, { method: 'POST', body: JSON.stringify({ archived }) });
      await onChanged();
      if (mountedRef.current) onClose();
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : '归档操作失败');
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  function handleDelete() {
    if (!card) return;
    setConfirmDeleteOpen(true);
  }

  async function confirmDelete() {
    if (!card) return;
    const targetCardId = card.id;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${targetCardId}`, { method: 'DELETE' });
      if (mountedRef.current) setConfirmDeleteOpen(false);
      await onChanged();
      if (mountedRef.current) onClose();
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '删除卡片失败');
        setConfirmDeleteOpen(false);
      }
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  const checkPercent =
    card && card.checklistTotal > 0 ? Math.round((card.checklistDone / card.checklistTotal) * 100) : 0;

  function handleDrawerPaste(e: ClipboardEvent<HTMLElement>) {
    if (!card || pending) return;
    const pastedFiles = extractClipboardFiles(e.clipboardData);
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    void attachmentsRef.current?.uploadFiles(pastedFiles);
  }

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <aside
        className="drawer-panel issue-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="任务卡片详情"
        onClick={e => e.stopPropagation()}
        onPaste={handleDrawerPaste}
      >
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
                  className="meta-select priority-select"
                  value={card.priority}
                  disabled={pending}
                  onChange={p => void patchCard({ priority: p })}
                  options={(['high', 'medium', 'low'] as const).map(p => ({
                    value: p,
                    label: priorityLabels[p],
                    dotColor: PRIORITY_DOTS[p],
                  }))}
                />
                {(selectableDefaultAgents.length > 0 || Boolean(card.defaultAgentId)) && (
                  <Select
                    aria-label="卡片默认 Agent"
                    className="meta-select agent-select"
                    value={card.defaultAgentId ?? defaultAgent?.id ?? ''}
                    placeholder="默认：未设置"
                    disabled={pending}
                    onChange={v => void patchCard({ defaultAgentId: v || null })}
                    options={selectableDefaultAgents.map(a => ({
                      value: a.id,
                      label: a.enabled ? `默认：${a.name}` : `默认：${a.name}（已暂停）`,
                      dotColor: !a.enabled ? '#a8b0c4' : a.online ? '#06d6a0' : '#eab308',
                    }))}
                  />
                )}
              </>
            )}
          </div>
          <div className="drawer-header-actions">
            {card && (
              <>
                {card.status === 'todo' && (
                  <button
                    type="button"
                    className="btn primary xs has-tooltip"
                    data-tooltip={
                      effectiveDefaultAgent ? `移入进行中并唤醒 ${effectiveDefaultAgent.name}` : '移入进行中开始执行'
                    }
                    disabled={pending}
                    onClick={() => void changeStatus('doing')}
                  >
                    <Play size={12} fill="currentColor" /> 执行
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost xs has-tooltip"
                  data-tooltip="跳转到下方评论区"
                  onClick={() => commentsRef.current?.jumpToComposer()}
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
              <div className="drawer-skeleton" role="status" aria-busy="true" aria-label="正在加载卡片详情">
                <span className="skeleton-line h-lg w-60" />
                <div className="drawer-skeleton-pills">
                  <span className="skeleton-pill" />
                  <span className="skeleton-pill" />
                </div>
                <div className="drawer-skeleton-card">
                  <span className="skeleton-line w-100" />
                  <span className="skeleton-line w-90" />
                  <span className="skeleton-line w-75" />
                </div>
                <div className="drawer-skeleton-card">
                  <span className="skeleton-line w-45" />
                  <span className="skeleton-line w-90" />
                </div>
              </div>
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
                    <>
                      <input
                        className="title-input"
                        value={titleDraft}
                        maxLength={200}
                        readOnly={savingTitle}
                        autoFocus
                        aria-label="卡片标题"
                        aria-busy={savingTitle}
                        aria-invalid={Boolean(titleError)}
                        aria-describedby={titleError ? 'title-inline-error' : undefined}
                        onChange={e => {
                          setTitleDraft(e.target.value);
                          if (titleError) setTitleError('');
                        }}
                        onBlur={() => {
                          if (skipTitleBlurRef.current) {
                            skipTitleBlurRef.current = false;
                            return;
                          }
                          if (titleError) return;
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
                            if (!savingTitle) {
                              skipTitleBlurRef.current = true;
                              setTitleError('');
                              setEditingTitle(false);
                            }
                          }
                        }}
                      />
                      {titleError && (
                        <div id="title-inline-error" className="inline-add-error" role="alert">
                          {titleError}
                        </div>
                      )}
                    </>
                  ) : (
                    <h2
                      className="editable-title"
                      onClick={() => {
                        skipTitleBlurRef.current = false;
                        setTitleDraft(card.title);
                        setTitleError('');
                        setEditingTitle(true);
                      }}
                    >
                      {card.title}
                    </h2>
                  )}
                </div>

                {/* Compact Tags + Quick @ Collaborator Bar */}
                <div className="meta-strip">
                  <div className="tags-section">
                    <div className="tags-bar">
                      <Tag size={13} className="tags-icon" aria-hidden="true" />
                      {card.tags.map(t => (
                        <span key={t} className="tag-chip">
                          <span>{t}</span>
                          <button
                            type="button"
                            className="has-tooltip"
                            data-tooltip="移除标签"
                            disabled={pending}
                            onClick={() => void removeTag(t)}
                            aria-label={`移除标签 ${t}`}
                          >
                            <X size={11} aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                      <form className={`tag-add-form ${tagError ? 'has-error' : ''}`} onSubmit={e => void addTag(e)}>
                        <input
                          ref={tagInputRef}
                          value={newTag}
                          disabled={pending}
                          onChange={e => {
                            setNewTag(e.target.value);
                            if (tagError) setTagError('');
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                              e.preventDefault();
                              return;
                            }
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === 'Escape' && (newTag || tagError)) {
                              e.preventDefault();
                              e.stopPropagation();
                              if (!addingTag) {
                                setNewTag('');
                                setTagError('');
                              }
                            }
                          }}
                          placeholder={addingTag ? '添加中…' : '+ 标签'}
                          maxLength={40}
                          aria-label="添加标签"
                          aria-invalid={Boolean(tagError)}
                          aria-describedby={tagError ? 'tag-inline-error' : undefined}
                        />
                        {newTag.trim() && (
                          <button type="submit" className="tag-add-submit" disabled={pending} aria-label="确认添加标签">
                            {addingTag ? '添加中…' : '添加'}
                          </button>
                        )}
                      </form>
                      {card.tags.length >= 20 && (
                        <span className="tags-limit-badge has-tooltip" data-tooltip="标签已达 20 个上限">
                          {card.tags.length}/20
                        </span>
                      )}
                    </div>
                    {tagError && (
                      <div id="tag-inline-error" className="inline-add-error" role="alert">
                        {tagError}
                      </div>
                    )}
                  </div>
                </div>

                {/* Pinned Human Decision Cards */}
                <CardDecisionsSection
                  key={`decisions-${card.id}`}
                  projectId={card.projectId}
                  agents={agents}
                  decisions={card.decisions}
                  pending={pending}
                  onResolve={resolveDecision}
                  onDismiss={dismissDecision}
                />

                {/* Active Parallel Participants (hidden when empty) */}
                {card.participants.length > 0 && (
                  <section className="clean-section">
                    <div className="section-row">
                      <h3>协作者 ({card.participants.length})</h3>
                    </div>
                    <div className="participant-list">
                      {card.participants.map(p => {
                        const isFailed = !p.processing && p.lastOutcome === 'failed';
                        const isNoWrite = !p.processing && p.lastOutcome === 'no_write';
                        const isStopped = !p.processing && (p.state === 'paused' || p.lastOutcome === 'stopped');
                        const rowTone = p.processing
                          ? 'is-running'
                          : isFailed
                            ? 'is-failed'
                            : isNoWrite
                              ? 'is-no-write'
                              : '';
                        const dotClass = p.processing
                          ? 'pulse-dot'
                          : isFailed
                            ? 'dot danger'
                            : isNoWrite || p.state === 'paused'
                              ? 'dot warning'
                              : 'dot muted';
                        const activityLabel = p.processing
                          ? p.activityText || '正在执行…'
                          : isFailed
                            ? p.lastOutcomeSummary
                              ? `上轮执行失败：${p.lastOutcomeSummary}`
                              : '上轮执行失败'
                            : isNoWrite
                              ? '上轮未写入卡片'
                              : isStopped
                                ? p.lastOutcomeSummary || p.activityText || '已停止'
                                : '空闲';
                        const activityTooltip =
                          !p.processing && (isFailed || isNoWrite || isStopped)
                            ? p.lastOutcomeSummary || (isNoWrite ? '执行已结束但未写入更新，可重新 @ 重试' : undefined)
                            : undefined;

                        return (
                          <div key={p.agentId} className={`participant-row ${rowTone}`}>
                            <div className="participant-left">
                              <span className={dotClass} />
                              <ActorMark variant={p.driver} size="sm" />
                              <strong>{p.agentName}</strong>
                              {shouldShowDriverBadge(p.agentName, p.driver) && (
                                <span className="driver-badge xs">{driverLabels[p.driver]}</span>
                              )}
                              <span
                                className={`participant-activity${isFailed ? ' is-failed' : isNoWrite ? ' is-no-write' : ''}${activityTooltip ? ' has-tooltip' : ''}`}
                                {...(activityTooltip ? { 'data-tooltip': activityTooltip } : {})}
                              >
                                {activityLabel}
                              </span>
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
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Collapsible Live Execution Steps & Historical Run Replay */}
                <CardRunHistorySection
                  cardId={card.id}
                  hasRunningParticipant={card.participants.some(p => p.processing)}
                  participantCount={card.participants.length}
                  subscribeRunSteps={subscribeRunSteps}
                />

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
                          setBodyError('');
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
                        readOnly={savingBody}
                        autoFocus
                        aria-label="任务正文"
                        aria-busy={savingBody}
                        aria-invalid={Boolean(bodyError)}
                        aria-describedby={bodyError ? 'body-inline-error' : undefined}
                        onChange={e => {
                          setBodyDraft(e.target.value);
                          if (bodyError) setBodyError('');
                        }}
                        onKeyDown={e => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!savingBody) {
                              setBodyError('');
                              setEditingBody(false);
                            }
                          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            if (!pending && !savingBody) void saveBody();
                          }
                        }}
                        placeholder="写下需求、方案或验收标准（支持 Markdown，⌘↵ 保存）"
                      />
                      {bodyError && (
                        <div id="body-inline-error" className="inline-add-error" role="alert">
                          {bodyError}
                        </div>
                      )}
                      <div className="form-actions">
                        <button
                          type="button"
                          className="btn ghost small"
                          disabled={savingBody}
                          onClick={() => {
                            setBodyError('');
                            setEditingBody(false);
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn primary small has-tooltip tooltip-right"
                          data-tooltip="保存正文 (⌘+Enter)"
                          disabled={pending || savingBody}
                          onClick={() => void saveBody()}
                        >
                          <Check size={14} /> {savingBody ? '保存中…' : '保存正文'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="doc-body"
                      onClick={() => {
                        if (window.getSelection()?.toString()) return;
                        setBodyDraft(card.body);
                        setBodyError('');
                        setEditingBody(true);
                      }}
                    >
                      {card.body ? (
                        <MarkdownContent content={card.body} />
                      ) : (
                        <p className="muted">点击补充任务文档，或在下方 @Agent 协助整理…</p>
                      )}
                    </div>
                  )}
                </section>

                {/* Input Attachments (Images + Files + Lightbox) */}
                <CardAttachmentsSection
                  key={`attachments-${card.id}`}
                  ref={attachmentsRef}
                  projectId={card.projectId}
                  cardId={card.id}
                  attachments={card.attachments}
                  pending={pending}
                  onChanged={async () => {
                    if (mountedRef.current) await load(card.id);
                    await onChanged();
                  }}
                />

                {/* Checklist with Progress Bar */}
                <section className="clean-section">
                  <div className="section-row">
                    <h3>任务清单</h3>
                    {card.checklistTotal > 0 && (
                      <div className="check-progress">
                        <span className="muted xs">
                          {card.checklistDone}/{card.checklistTotal}
                        </span>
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
                          <button
                            type="button"
                            className="check-toggle"
                            disabled={pending}
                            onClick={() => void toggleCheck(item.id)}
                          >
                            {item.done ? (
                              <CheckSquare size={15} className="check-done-icon" />
                            ) : (
                              <Square size={15} className="muted" />
                            )}
                            <span>{item.text}</span>
                          </button>
                          <div className="check-row-meta">
                            {item.updatedBy && <small className="muted xs">{item.updatedBy}</small>}
                            <button
                              type="button"
                              className="icon-btn xs danger check-del has-tooltip tooltip-right"
                              data-tooltip="删除此项"
                              aria-label="删除此项"
                              disabled={pending}
                              onClick={() => void removeCheck(item.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <form
                    className={`inline-add ${checklistError ? 'has-error' : ''}`}
                    onSubmit={e => void addChecklistItem(e)}
                  >
                    <div className="inline-add-row">
                      <input
                        ref={checklistInputRef}
                        value={newCheck}
                        disabled={pending}
                        maxLength={500}
                        onChange={e => {
                          setNewCheck(e.target.value);
                          if (checklistError) setChecklistError('');
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                            e.preventDefault();
                          }
                        }}
                        placeholder="+ 添加任务清单项，回车保存…"
                        aria-label="添加任务清单项"
                        aria-invalid={Boolean(checklistError)}
                        aria-describedby={checklistError ? 'checklist-inline-error' : undefined}
                      />
                      <button
                        type="submit"
                        className="btn ghost xs inline-add-submit"
                        disabled={pending || !newCheck.trim()}
                      >
                        {addingCheck ? '添加中…' : '添加'}
                      </button>
                    </div>
                    {checklistError && (
                      <div id="checklist-inline-error" className="inline-add-error" role="alert">
                        {checklistError}
                      </div>
                    )}
                  </form>
                </section>

                {/* Compact Sub-cards & Outputs */}
                <section className="clean-section compact-block">
                  <div className="section-row">
                    <h3>子任务 ({card.children.length})</h3>
                    {!addingChild && (
                      <button
                        type="button"
                        className="btn ghost xs has-tooltip tooltip-right"
                        data-tooltip="拆分一张关联子卡片"
                        disabled={pending}
                        onClick={() => {
                          setChildError('');
                          setAddingChild(true);
                        }}
                      >
                        <Plus size={12} /> 拆分
                      </button>
                    )}
                  </div>
                  {card.children.length > 0 && (
                    <div className="subcards-list">
                      {card.children.map(child => (
                        <button
                          key={child.id}
                          type="button"
                          className="subcard-row"
                          onClick={() => onSelectCard(child.id)}
                        >
                          <span className={`status-dot ${child.status}`} />
                          <span className="subcard-title">{child.title}</span>
                          <span className="muted xs">{cardStatusLabels[child.status]}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {addingChild && (
                    <form
                      className={`inline-add ${childError ? 'has-error' : ''}`}
                      onSubmit={e => void addChildCard(e)}
                      onBlur={e => {
                        if (
                          !submittingChild &&
                          !newChildTitle.trim() &&
                          !childError &&
                          !e.currentTarget.contains(e.relatedTarget as Node | null)
                        ) {
                          setAddingChild(false);
                        }
                      }}
                    >
                      <div className="inline-add-row">
                        <input
                          autoFocus
                          value={newChildTitle}
                          disabled={pending}
                          maxLength={200}
                          onChange={e => {
                            setNewChildTitle(e.target.value);
                            if (childError) setChildError('');
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                              e.preventDefault();
                              return;
                            }
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              if (!submittingChild) {
                                setNewChildTitle('');
                                setChildError('');
                                setAddingChild(false);
                              }
                            }
                          }}
                          placeholder="输入子卡片标题，回车创建…"
                          aria-label="子卡片标题"
                          aria-invalid={Boolean(childError)}
                          aria-describedby={childError ? 'child-card-inline-error' : undefined}
                        />
                        <button
                          type="submit"
                          className="btn ghost xs inline-add-submit"
                          disabled={pending || !newChildTitle.trim()}
                        >
                          {submittingChild ? '创建中…' : '创建'}
                        </button>
                        <button
                          type="button"
                          className="btn ghost xs inline-add-submit"
                          disabled={submittingChild}
                          onClick={() => {
                            setNewChildTitle('');
                            setChildError('');
                            setAddingChild(false);
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </form>
                  )}
                  {childError && (
                    <div id="child-card-inline-error" className="inline-add-error" role="alert">
                      {childError}
                    </div>
                  )}
                </section>

                <section className="clean-section compact-block">
                  <div className="section-row">
                    <h3>产出 ({card.outputs.length})</h3>
                  </div>
                  {card.outputs.length === 0 ? (
                    <p className="muted xs">Agent 生成的交付报告、文件、截图或分支会显示在这里。</p>
                  ) : (
                    <div className="outputs-list">
                      {card.outputs.map(out => {
                        const att = out.attachment;
                        const isImage = att?.kind === 'image';
                        const canPreviewAtt = Boolean(att && isTextPreviewableAttachment(att));
                        const canOpenPreview = Boolean(canPreviewAtt || (!att && out.path));
                        const canReveal = Boolean(att || out.path);
                        const displayName = att?.filename ?? out.path ?? out.label;
                        const showBranchChip = Boolean(out.branch && out.branch !== displayName);
                        const isLoading = previewLoadingId === out.id;
                        const isRevealing = revealingOutputId === out.id;
                        const hasActions = Boolean(canOpenPreview || isImage || out.url || att || canReveal);
                        return (
                          <div key={out.id} className="output-card">
                            {isImage && att ? (
                              <button
                                type="button"
                                className="output-image-thumb"
                                onClick={() => {
                                  setOutputLightboxError('');
                                  setCopiedLightboxPath(false);
                                  setOutputLightbox(att);
                                }}
                                title={`点击放大查看 ${att.filename}`}
                              >
                                <img src={att.url} alt={att.filename} loading="lazy" />
                                <span className="output-image-zoom" aria-hidden="true">
                                  <ZoomIn size={13} />
                                </span>
                              </button>
                            ) : (
                              <span className="output-icon-box" aria-hidden="true">
                                {!att && !out.path && out.url ? (
                                  <ExternalLink size={15} />
                                ) : !att && !out.path && out.branch ? (
                                  <GitBranch size={15} />
                                ) : (
                                  <FileText size={16} />
                                )}
                              </span>
                            )}
                            <div className="output-main">
                              <div className="output-top">
                                {canOpenPreview ? (
                                  <button
                                    type="button"
                                    className="output-title-btn"
                                    disabled={isLoading}
                                    onClick={() => void openPreview(out)}
                                    title={displayName}
                                  >
                                    {displayName}
                                  </button>
                                ) : isImage && att ? (
                                  <button
                                    type="button"
                                    className="output-title-btn"
                                    onClick={() => {
                                      setOutputLightboxError('');
                                      setCopiedLightboxPath(false);
                                      setOutputLightbox(att);
                                    }}
                                    title={displayName}
                                  >
                                    {displayName}
                                  </button>
                                ) : att ? (
                                  <button
                                    type="button"
                                    className="output-title-btn"
                                    disabled={isRevealing}
                                    onClick={() => void handleRevealOutput(out)}
                                    title={`在访达中显示 ${att.filename}`}
                                  >
                                    {displayName}
                                  </button>
                                ) : out.url ? (
                                  <a
                                    href={out.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="output-title-btn"
                                    title={out.url}
                                  >
                                    {displayName}
                                  </a>
                                ) : (
                                  <strong className="output-title" title={displayName}>
                                    {displayName}
                                  </strong>
                                )}
                                {hasActions && (
                                  <div className="output-actions">
                                    {canOpenPreview && (
                                      <button
                                        type="button"
                                        className="output-preview-btn"
                                        disabled={isLoading}
                                        onClick={() => void openPreview(out)}
                                      >
                                        {isLoading ? '加载中…' : '预览'}
                                      </button>
                                    )}
                                    {isImage && att && (
                                      <button
                                        type="button"
                                        className="output-preview-btn"
                                        onClick={() => {
                                          setOutputLightboxError('');
                                          setCopiedLightboxPath(false);
                                          setOutputLightbox(att);
                                        }}
                                      >
                                        查看
                                      </button>
                                    )}
                                    {att && !canPreviewAtt && !isImage && (
                                      <button
                                        type="button"
                                        className="output-preview-btn"
                                        disabled={isRevealing}
                                        onClick={() => void handleRevealOutput(out)}
                                        title={`在访达中显示：${att.localPath}`}
                                      >
                                        <FolderOpen size={12} /> {isRevealing ? '打开中…' : '访达显示'}
                                      </button>
                                    )}
                                    {out.url && (
                                      <a href={out.url} target="_blank" rel="noreferrer" className="output-preview-btn">
                                        <ExternalLink size={12} /> 打开
                                      </a>
                                    )}
                                    {canReveal && (canOpenPreview || isImage) && (
                                      <button
                                        type="button"
                                        className="output-icon-action"
                                        disabled={isRevealing}
                                        onClick={() => void handleRevealOutput(out)}
                                        title={att ? `在访达中显示：${att.localPath}` : `在访达中显示 ${displayName}`}
                                        aria-label={`在访达中显示 ${displayName}`}
                                      >
                                        <FolderOpen size={14} />
                                      </button>
                                    )}
                                    {att && (
                                      <a
                                        href={`${att.url}?download=1`}
                                        download={att.filename}
                                        className="output-icon-action"
                                        title={`导出 ${att.filename}`}
                                        aria-label={`导出 ${att.filename}`}
                                      >
                                        <Download size={14} />
                                      </a>
                                    )}
                                  </div>
                                )}
                              </div>
                              {out.summary && (
                                <p className="output-summary" title={out.summary}>
                                  {out.summary}
                                </p>
                              )}
                              <div className="output-meta">
                                {att && (
                                  <>
                                    <span>{formatFileSize(att.sizeBytes)}</span>
                                    <span className="output-meta-sep" aria-hidden="true">
                                      ·
                                    </span>
                                  </>
                                )}
                                <span className="output-meta-actor">
                                  <DriverGlyph variant={out.driver ?? 'human'} size={11} />
                                  {out.actorName}
                                </span>
                                {showBranchChip && (
                                  <span className="branch-chip">
                                    <GitBranch size={11} /> {out.branch}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {preview &&
                    (() => {
                      const matchedOut = card.outputs.find(o => o.id === preview.outputId);
                      const matchedAtt = matchedOut?.attachment;
                      return (
                        <OutputPreviewModal
                          key={preview.outputId}
                          preview={preview}
                          localPath={preview.localPath ?? matchedAtt?.localPath}
                          onReveal={matchedOut ? () => revealOutputStrict(matchedOut) : undefined}
                          exportUrl={matchedAtt ? `${matchedAtt.url}?download=1` : undefined}
                          exportName={matchedAtt?.filename}
                          onClose={() => setPreview(null)}
                        />
                      );
                    })()}

                  {outputLightbox &&
                    createPortal(
                      <div
                        className="lightbox-overlay"
                        role="dialog"
                        aria-modal="true"
                        aria-label={`查看图片 ${outputLightbox.filename}`}
                        onClick={() => {
                          setOutputLightbox(null);
                          setOutputLightboxError('');
                        }}
                      >
                        <div className="lightbox-shell" onClick={e => e.stopPropagation()}>
                          <div className="lightbox-bar">
                            <div className="lightbox-meta">
                              <strong>{outputLightbox.filename}</strong>
                              <span className="lightbox-size">{formatFileSize(outputLightbox.sizeBytes)}</span>
                            </div>
                            <div className="lightbox-actions">
                              <button
                                type="button"
                                className="lightbox-btn"
                                disabled={revealingOutputId === outputLightbox.id}
                                onClick={() => void handleRevealOutputLightbox(outputLightbox)}
                              >
                                <FolderOpen size={13} />{' '}
                                {revealingOutputId === outputLightbox.id ? '打开中…' : '在访达中显示'}
                              </button>
                              <button
                                type="button"
                                className="lightbox-btn"
                                onClick={() => void copyOutputLightboxPath(outputLightbox)}
                              >
                                {copiedLightboxPath ? (
                                  <>
                                    <Check size={13} /> 已复制路径
                                  </>
                                ) : (
                                  <>
                                    <Copy size={13} /> 复制路径
                                  </>
                                )}
                              </button>
                              <a
                                href={`${outputLightbox.url}?download=1`}
                                download={outputLightbox.filename}
                                className="lightbox-btn"
                              >
                                <Download size={13} /> 导出
                              </a>
                              <button
                                type="button"
                                className="lightbox-btn icon"
                                aria-label="关闭大图预览"
                                onClick={() => {
                                  setOutputLightbox(null);
                                  setOutputLightboxError('');
                                }}
                              >
                                <X size={15} />
                              </button>
                            </div>
                          </div>
                          {outputLightboxError && (
                            <div className="lightbox-error" role="alert">
                              {outputLightboxError}
                            </div>
                          )}
                          <div className="lightbox-stage">
                            <img src={outputLightbox.url} alt={outputLightbox.filename} className="lightbox-img" />
                          </div>
                        </div>
                      </div>,
                      document.body,
                    )}
                </section>
              </div>

              {/* LOWER: Pure Issue Comments Section */}
              <CardCommentsSection
                key={`comments-${card.id}`}
                ref={commentsRef}
                projectId={card.projectId}
                comments={comments}
                agents={agents}
                projectAgents={projectAgents}
                effectiveDefaultAgent={effectiveDefaultAgent}
                pending={pending}
                onSubmitComment={submitComment}
              />
            </>
          )}
        </div>

        {/* Dedicated Read-Only Audit Modal */}
        {card && (
          <CardAuditModal
            key={`audit-${card.id}`}
            open={auditOpen}
            auditEvents={auditEvents}
            revisions={card.revisions}
            onClose={() => setAuditOpen(false)}
          />
        )}

        <ConfirmDialog
          open={confirmDeleteOpen && Boolean(card)}
          title="永久删除卡片"
          description={card ? `删除后「${card.title}」及其评论、清单均无法恢复。` : ''}
          confirmLabel="永久删除卡片"
          tone="danger"
          pending={pending}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setConfirmDeleteOpen(false)}
        />
      </aside>
    </div>
  );
}
