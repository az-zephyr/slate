import {
  type AgentInfo,
  type CardDetail,
  type CardEvent,
  type CardStatus,
  cardStatusLabels,
  type Priority,
  type Project,
  priorityLabels,
} from '@slate/contracts';
import { Archive, Check, History, MessageSquare, Pencil, Play, Trash2, X } from 'lucide-react';
import { type ClipboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { extractClipboardFiles } from './attachments-utils';
import { ConfirmDialog } from './ConfirmDialog';
import { type CardAttachmentsHandle, CardAttachmentsSection } from './card-drawer/CardAttachmentsSection';
import { CardAuditModal } from './card-drawer/CardAuditModal';
import { CardChecklistSection } from './card-drawer/CardChecklistSection';
import { type CardCommentsHandle, CardCommentsSection } from './card-drawer/CardCommentsSection';
import { CardDecisionsSection } from './card-drawer/CardDecisionsSection';
import { type CardOutputsHandle, CardOutputsSection } from './card-drawer/CardOutputsSection';
import { CardParticipantsSection } from './card-drawer/CardParticipantsSection';
import { type CardSubcardsHandle, CardSubcardsSection } from './card-drawer/CardSubcardsSection';
import { CardTagsSection } from './card-drawer/CardTagsSection';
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
  onClose: () => void;
  onChanged: () => Promise<void>;
  onSelectCard: (cardId: string) => void;
}

export function CardDrawer({
  cardId,
  project,
  agents,
  refreshTick,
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
  const [auditOpen, setAuditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const attachmentsRef = useRef<CardAttachmentsHandle>(null);
  const commentsRef = useRef<CardCommentsHandle>(null);
  const outputsRef = useRef<CardOutputsHandle>(null);
  const subcardsRef = useRef<CardSubcardsHandle>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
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
      if (outputsRef.current?.dismissLightbox()) {
        return;
      }
      if (attachmentsRef.current?.dismissLightbox() || commentsRef.current?.dismissLightbox()) {
        return;
      }
      if (auditOpen) {
        setAuditOpen(false);
        return;
      }
      if (outputsRef.current?.dismissPreview()) {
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
      if (subcardsRef.current?.dismissForm()) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cardId, auditOpen, editingTitle, savingTitle, editingBody, savingBody, onClose]);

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

  function createChildCard(title: string, onError: (message: string) => void) {
    if (!card) return Promise.resolve(false);
    const projectId = card.projectId;
    return runCardMutation(
      async id => {
        await api('/cards', {
          method: 'POST',
          body: JSON.stringify({ projectId, parentId: id, title }),
        });
      },
      '创建子任务失败',
      { onError },
    );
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

                {/* Compact Tags */}
                <CardTagsSection
                  key={`tags-${card.id}`}
                  tags={card.tags}
                  pending={pending}
                  onPatchTags={(tags, onError) => patchCard({ tags }, { onError })}
                />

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
                <CardParticipantsSection participants={card.participants} pending={pending} onStopAgent={stopAgent} />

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
                <CardChecklistSection
                  key={`checklist-${card.id}`}
                  checklist={card.checklist}
                  checklistDone={card.checklistDone}
                  checklistTotal={card.checklistTotal}
                  pending={pending}
                  onPatchChecklist={(checklist, onError) => patchCard({ checklist }, { onError })}
                />

                {/* Compact Sub-cards & Outputs */}
                <CardSubcardsSection
                  key={`subcards-${card.id}`}
                  ref={subcardsRef}
                  subcards={card.children}
                  pending={pending}
                  onSelectCard={onSelectCard}
                  onCreateChild={createChildCard}
                />

                <CardOutputsSection
                  key={`outputs-${card.id}`}
                  ref={outputsRef}
                  cardId={card.id}
                  outputs={card.outputs}
                  onError={setError}
                />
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
