import {
  type AgentInfo,
  type AssistantCardDraft,
  type AssistantStreamDelta,
  type CardAttachment,
  type CardStatus,
  type CardSummary,
  driverLabels,
  type Priority,
  type Project,
  type ProjectAssistantRun,
} from '@slate/contracts';
import { AlertTriangle, CheckSquare, Plus, SquareTerminal, Trash2, X } from 'lucide-react';
import { type ClipboardEvent, type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from './AttachmentPicker';
import { api, cloneAttachments } from './api';
import { extractClipboardFiles } from './attachments-utils';
import { CREATE_CARD_MODE_STORAGE_KEY, type CreateCardMode, resolveCreateCardInitialMode } from './board-state';
import { filterEligibleAgentsForProject } from './card-drawer/utils';
import { Select } from './Select';

const COLUMNS: { id: CardStatus; label: string; dotColor: string }[] = [
  { id: 'todo', label: '待办', dotColor: '#2563eb' },
  { id: 'doing', label: '进行中', dotColor: '#ff6b35' },
  { id: 'review', label: '待验收', dotColor: '#eab308' },
  { id: 'done', label: '已完成', dotColor: '#06d6a0' },
];

const PRIORITY_OPTIONS: { value: Priority; label: string; dotColor: string }[] = [
  { value: 'high', label: '高优先', dotColor: '#ff5a1f' },
  { value: 'medium', label: '中优先', dotColor: '#2563eb' },
  { value: 'low', label: '低优先', dotColor: '#06d6a0' },
];

interface EditableChecklistItem {
  id: string;
  text: string;
}

interface EditableDraft {
  id: string;
  checked: boolean;
  title: string;
  body: string;
  status: CardStatus;
  priority: Priority;
  tagsText: string;
  checklist: EditableChecklistItem[];
  defaultAgentId: string | null;
  parentId: string | null;
  duplicateOfCardId: string | null;
  duplicateReason?: string;
}

let nextDraftClientId = 0;

function createDraftClientId(prefix: string): string {
  nextDraftClientId += 1;
  return `${prefix}-${nextDraftClientId}`;
}

function formatAgentChipLabel(agent: AgentInfo): string {
  const driverLabel = driverLabels[agent.driver];
  return driverLabel.toLowerCase() === agent.name.trim().toLowerCase() ? agent.name : `${agent.name} (${driverLabel})`;
}

interface CreateCardModalProps {
  open: boolean;
  initialStatus: CardStatus;
  project: Project | null;
  cards: CardSummary[];
  agents: AgentInfo[];
  draftRun: ProjectAssistantRun | null;
  streamState?: AssistantStreamDelta;
  onDraftRunChange: (run: ProjectAssistantRun | null) => void;
  onClose: () => void;
  onMinimize: () => void;
  onOpenCard: (cardId: string) => void;
  onOpenAgents: () => void;
  onCreated: (createdCards: { id: string; defaultAgentId: string | null }[]) => Promise<void>;
}

function readStoredCreateCardMode(): string | null {
  try {
    return window.localStorage.getItem(CREATE_CARD_MODE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredCreateCardMode(mode: CreateCardMode) {
  try {
    window.localStorage.setItem(CREATE_CARD_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or restricted browser context errors
  }
}

function toEditableDraft(
  draft: AssistantCardDraft,
  fallbackAgentId: string | null,
  eligibleAgentIds: ReadonlySet<string>,
): EditableDraft {
  const suggested = draft.suggestedAgentIds.find(id => eligibleAgentIds.has(id)) ?? null;
  const defaultAgentId = suggested ?? fallbackAgentId;
  return {
    id: createDraftClientId('draft'),
    checked: true,
    title: draft.title,
    body: draft.body,
    status: 'todo',
    priority: draft.priority,
    tagsText: draft.tags.join(' '),
    checklist: draft.checklist.map(text => ({ id: createDraftClientId('check'), text })),
    defaultAgentId,
    parentId: draft.parentId ?? null,
    duplicateOfCardId: draft.duplicateOfCardId ?? null,
    duplicateReason: draft.duplicateReason,
  };
}

export function CreateCardModal({
  open,
  initialStatus,
  project,
  cards,
  agents,
  draftRun,
  streamState,
  onDraftRunChange,
  onClose,
  onMinimize,
  onOpenCard,
  onOpenAgents,
  onCreated,
}: CreateCardModalProps) {
  const eligibleAgents = useMemo(() => filterEligibleAgentsForProject(agents, project?.id), [agents, project?.id]);
  const eligibleAgentIds = useMemo(() => new Set(eligibleAgents.map(a => a.id)), [eligibleAgents]);
  const onlineAgents = useMemo(() => eligibleAgents.filter(a => a.online), [eligibleAgents]);
  const defaultDraftAgentId = useMemo(() => {
    if (project?.defaultAgentId && onlineAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return onlineAgents[0]?.id ?? '';
  }, [project?.defaultAgentId, onlineAgents]);

  const [mode, setMode] = useState<CreateCardMode>('ai');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiAgentId, setAiAgentId] = useState('');
  const [includeExistingCards, setIncludeExistingCards] = useState(true);
  const [readWorkspace, setReadWorkspace] = useState(true);
  const [clarifyAnswer, setClarifyAnswer] = useState('');
  const [drafts, setDrafts] = useState<EditableDraft[]>([]);
  const [hydratedRunId, setHydratedRunId] = useState<string | null>(null);
  const [newCheckItem, setNewCheckItem] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');

  // Manual form state
  const [manualTitle, setManualTitle] = useState('');
  const [manualBody, setManualBody] = useState('');
  const [manualPriority, setManualPriority] = useState<Priority>('medium');
  const [manualStatus, setManualStatus] = useState<CardStatus>(initialStatus);
  const [manualTags, setManualTags] = useState('');
  const [manualDefaultAgentId, setManualDefaultAgentId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<CardAttachment[]>([]);
  const attachmentPickerRef = useRef<AttachmentPickerHandle>(null);

  const defaultCardAgentId = useMemo(() => {
    if (project?.defaultAgentId && eligibleAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return (onlineAgents[0] ?? eligibleAgents[0])?.id ?? null;
  }, [project?.defaultAgentId, eligibleAgents, onlineAgents]);
  const wasOpenRef = useRef(false);
  const cardsById = useMemo(() => new Map(cards.map(c => [c.id, c])), [cards]);
  const isRunning = draftRun?.status === 'queued' || draftRun?.status === 'running';
  const showDraftReview = mode === 'ai' && draftRun?.status === 'succeeded' && drafts.length > 0;

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setManualStatus(initialStatus);
    setManualDefaultAgentId(defaultCardAgentId);
    setLocalError('');
    if (!draftRun) setAttachments([]);
    const hasActiveDraftRun = Boolean(
      draftRun && (draftRun.status === 'queued' || draftRun.status === 'running' || draftRun.status === 'succeeded'),
    );
    setMode(
      resolveCreateCardInitialMode({
        storedMode: readStoredCreateCardMode(),
        hasActiveDraftRun,
        hasOnlineAgent: onlineAgents.length > 0,
      }),
    );
  }, [open, initialStatus, defaultCardAgentId, onlineAgents.length, draftRun]);

  useEffect(() => {
    if (!aiAgentId || !onlineAgents.some(a => a.id === aiAgentId)) {
      if (aiAgentId !== defaultDraftAgentId) setAiAgentId(defaultDraftAgentId);
    }
  }, [aiAgentId, onlineAgents, defaultDraftAgentId]);

  useEffect(() => {
    if (draftRun?.status === 'succeeded' && draftRun.result && hydratedRunId !== draftRun.id) {
      setDrafts(draftRun.result.drafts.map(d => toEditableDraft(d, defaultCardAgentId, eligibleAgentIds)));
      setHydratedRunId(draftRun.id);
      setClarifyAnswer('');
      setNewCheckItem('');
    }
  }, [draftRun, hydratedRunId, defaultCardAgentId, eligibleAgentIds]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (isRunning || showDraftReview) onMinimize();
      else onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isRunning, showDraftReview, onMinimize, onClose]);

  if (!open) return null;

  async function startAiDraft(promptText: string, allowMultipleCards = false) {
    if (!project) return;
    const targetAgent = aiAgentId || defaultDraftAgentId;
    if (!targetAgent) {
      setLocalError('暂无在线 Agent，可先启动 CLI 或切换为手动表单');
      return;
    }
    if (!promptText.trim()) {
      setLocalError('请先描述你想创建的任务目标');
      return;
    }
    setLocalError('');
    setSubmitting(true);
    try {
      const run = await api<ProjectAssistantRun>('/assistant/runs', {
        method: 'POST',
        body: JSON.stringify({
          projectId: project.id,
          agentId: targetAgent,
          kind: 'card_draft',
          prompt: promptText.trim(),
          attachmentIds: attachments.map(a => a.id),
          options: {
            includeExistingCards,
            readWorkspace: Boolean(project.rootPath) && readWorkspace,
            allowMultipleCards,
          },
        }),
      });
      setHydratedRunId(null);
      setDrafts([]);
      onDraftRunChange(run);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '发起 AI 整理失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelAiRun() {
    if (!draftRun) return;
    try {
      await api(`/assistant/runs/${draftRun.id}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      onDraftRunChange(null);
      setDrafts([]);
      setHydratedRunId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '取消失败');
    }
  }

  function resetToInput() {
    onDraftRunChange(null);
    setDrafts([]);
    setHydratedRunId(null);
    setLocalError('');
  }

  function selectMode(nextMode: CreateCardMode) {
    setMode(nextMode);
    writeStoredCreateCardMode(nextMode);
  }

  function updateDraft(index: number, patch: Partial<EditableDraft>) {
    setDrafts(prev => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  }

  async function cloneAttachmentsForProject(projectId: string, source: CardAttachment[]): Promise<string[]> {
    const cloned = await cloneAttachments(
      projectId,
      source.map(att => att.id),
    );
    return cloned.map(att => att.id);
  }

  async function commitDrafts() {
    if (!project) return;
    const selected = drafts.filter(d => d.checked && d.title.trim());
    if (selected.length === 0) return;
    setSubmitting(true);
    setLocalError('');
    try {
      const createdList: { id: string; defaultAgentId: string | null }[] = [];
      for (let i = 0; i < selected.length; i += 1) {
        const draft = selected[i]!;
        const tags = draft.tagsText
          .split(/[,，\s]+/)
          .map(s => s.trim())
          .filter(Boolean);
        const attachmentIds =
          attachments.length === 0
            ? []
            : i === 0
              ? attachments.map(a => a.id)
              : await cloneAttachmentsForProject(project.id, attachments);
        const resolvedDefaultAgentId =
          (draft.defaultAgentId && eligibleAgentIds.has(draft.defaultAgentId) ? draft.defaultAgentId : null) ??
          defaultCardAgentId;
        const created = await api<{ id: string }>('/cards', {
          method: 'POST',
          body: JSON.stringify({
            projectId: project.id,
            parentId: draft.parentId,
            defaultAgentId: resolvedDefaultAgentId,
            title: draft.title.trim(),
            body: draft.body.trim(),
            status: draft.status,
            priority: draft.priority,
            tags,
            checklist: draft.checklist
              .map(item => item.text.trim())
              .filter(Boolean)
              .map((text, idx) => ({ id: `ai-${Date.now()}-${idx}`, text, done: false })),
            attachmentIds,
          }),
        });
        createdList.push({ id: created.id, defaultAgentId: resolvedDefaultAgentId });
      }
      onDraftRunChange(null);
      setDrafts([]);
      setHydratedRunId(null);
      setAiPrompt('');
      setAttachments([]);
      await onCreated(createdList);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '创建卡片失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function submitManual(e: FormEvent) {
    e.preventDefault();
    if (!project || !manualTitle.trim()) return;
    const tags = manualTags
      .split(/[,，\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
    setSubmitting(true);
    setLocalError('');
    try {
      const resolvedDefaultAgentId =
        (manualDefaultAgentId && eligibleAgentIds.has(manualDefaultAgentId) ? manualDefaultAgentId : null) ??
        defaultCardAgentId;
      const created = await api<{ id: string }>('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: project.id,
          defaultAgentId: resolvedDefaultAgentId,
          title: manualTitle.trim(),
          body: manualBody.trim(),
          priority: manualPriority,
          status: manualStatus,
          tags,
          attachmentIds: attachments.map(a => a.id),
        }),
      });
      setManualTitle('');
      setManualBody('');
      setManualTags('');
      setAttachments([]);
      await onCreated([{ id: created.id, defaultAgentId: resolvedDefaultAgentId }]);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '创建卡片失败');
    } finally {
      setSubmitting(false);
    }
  }

  function handleModalPaste(e: ClipboardEvent<HTMLDivElement>) {
    if (isRunning || submitting || !project) return;
    const pastedFiles = extractClipboardFiles(e.clipboardData);
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    void attachmentPickerRef.current?.uploadFiles(pastedFiles);
  }

  const singleDraft = showDraftReview && drafts.length === 1 ? drafts[0] : null;
  const selectedDraftCount = drafts.filter(d => d.checked && d.title.trim()).length;

  return (
    <div className="modal-overlay" onClick={isRunning || showDraftReview ? onMinimize : onClose}>
      <div
        className={`modal-card ${showDraftReview ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="新建任务卡片"
        onClick={e => e.stopPropagation()}
        onPaste={handleModalPaste}
      >
        <div className="modal-head">
          <div className="mode-switch" role="tablist" aria-label="建卡方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'ai'}
              className={`mode-tab ${mode === 'ai' ? 'active' : ''}`}
              onClick={() => selectMode('ai')}
            >
              <SquareTerminal size={13} /> AI 建卡
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'manual'}
              className={`mode-tab ${mode === 'manual' ? 'active' : ''}`}
              onClick={() => selectMode('manual')}
            >
              手动表单
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭"
            onClick={isRunning || showDraftReview ? onMinimize : onClose}
          >
            <X size={16} />
          </button>
        </div>

        {localError && <div className="banner danger">{localError}</div>}
        {mode === 'ai' && draftRun?.status === 'failed' && (
          <div className="banner danger">
            <span>{draftRun.errorMessage || '生成失败，请检查 Agent 状态后重试'}</span>
          </div>
        )}

        {/* ===== AI Mode: Running State ===== */}
        {mode === 'ai' && isRunning && (
          <div className="ai-running-box">
            <div className="ai-running-line">
              <span className="pulse-dot" />
              <strong>
                {streamState?.stage === 'structuring'
                  ? `${draftRun.agentName} 正在组装卡片草稿与清单…`
                  : `${draftRun.agentName} 正在整理任务草稿…`}
              </strong>
            </div>
            {streamState?.text ? (
              <p className="ai-stream-preview">
                {streamState.text}
                {streamState.stage === 'streaming' && <span className="stream-cursor" aria-hidden="true" />}
              </p>
            ) : (
              <p className="ai-hint">{streamState?.activityText || draftRun.activityText || '正在整理任务草稿…'}</p>
            )}
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={() => void cancelAiRun()}>
                取消任务
              </button>
              <button type="button" className="btn" onClick={onMinimize}>
                收起到状态栏
              </button>
            </div>
          </div>
        )}

        {/* ===== AI Mode: Step 1 Input ===== */}
        {mode === 'ai' && !isRunning && !showDraftReview && (
          <div className="ai-stage">
            <label className="field">
              <span>任务描述</span>
              <textarea
                autoFocus
                rows={4}
                value={aiPrompt}
                onChange={e => setAiPrompt(e.target.value)}
                onKeyDown={e => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !submitting) {
                    e.preventDefault();
                    void startAiDraft(aiPrompt, false);
                  }
                }}
                placeholder="描述目标，或直接 ⌘V 粘贴截图 / 报错日志…"
              />
            </label>

            <AttachmentPicker
              ref={attachmentPickerRef}
              projectId={project?.id ?? null}
              attachments={attachments}
              onChange={setAttachments}
              disabled={submitting}
            />

            <div className="ai-options-bar">
              <div className="ai-checks">
                <label className="ai-check">
                  <input
                    type="checkbox"
                    checked={includeExistingCards}
                    onChange={e => setIncludeExistingCards(e.target.checked)}
                  />
                  <span>参考现有卡片防重复</span>
                </label>
                {project?.rootPath && (
                  <label className="ai-check">
                    <input type="checkbox" checked={readWorkspace} onChange={e => setReadWorkspace(e.target.checked)} />
                    <span>只读参考目录文件</span>
                  </label>
                )}
              </div>

              {onlineAgents.length > 0 ? (
                <div className="ai-agent-inline">
                  <Select
                    aria-label="选择整理 Agent"
                    value={aiAgentId || defaultDraftAgentId}
                    onChange={setAiAgentId}
                    className="meta-select"
                    options={onlineAgents.map(a => ({
                      value: a.id,
                      label: `${a.name} (${driverLabels[a.driver]})`,
                      dotColor: '#06d6a0',
                    }))}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="text-link xs"
                  onClick={() => {
                    onClose();
                    onOpenAgents();
                  }}
                >
                  无在线 Agent · 查看接入状态
                </button>
              )}
            </div>

            <p className="ai-hint">先生成可编辑草稿，确认后再写入看板（⌘↵）</p>

            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={submitting || !aiPrompt.trim() || onlineAgents.length === 0}
                onClick={() => void startAiDraft(aiPrompt, false)}
              >
                <SquareTerminal size={14} /> 生成草稿
              </button>
            </div>
          </div>
        )}

        {/* ===== AI Mode: Step 2 Single-Card Draft Review (Default) ===== */}
        {mode === 'ai' && singleDraft && (
          <div className="ai-stage draft-scroll-stage">
            {draftRun?.result?.clarifyQuestion && (
              <div className="draft-notice">
                <p>
                  <strong>补充确认（可选）：</strong>
                  {draftRun.result.clarifyQuestion}
                </p>
                <div className="draft-clarify-row">
                  <input
                    value={clarifyAnswer}
                    onChange={e => setClarifyAnswer(e.target.value)}
                    placeholder="补充一句重新整理，或直接改下方草稿…"
                  />
                  <button
                    type="button"
                    className="btn xs"
                    disabled={!clarifyAnswer.trim() || submitting}
                    onClick={() => void startAiDraft(`${aiPrompt}\n\n补充说明：${clarifyAnswer.trim()}`, false)}
                  >
                    重新整理
                  </button>
                </div>
              </div>
            )}

            {draftRun?.result?.splitSuggestion && (
              <div className="draft-split-hint">
                <span>{draftRun.result.splitSuggestion}</span>
                <button
                  type="button"
                  className="text-link xs"
                  disabled={submitting}
                  onClick={() => void startAiDraft(aiPrompt, true)}
                >
                  拆成多张卡
                </button>
              </div>
            )}

            {singleDraft.duplicateOfCardId && cardsById.has(singleDraft.duplicateOfCardId) && (
              <div className="draft-dup">
                <div className="draft-dup-text">
                  <AlertTriangle size={14} />
                  <span>
                    {singleDraft.parentId === singleDraft.duplicateOfCardId
                      ? `已设为《${cardsById.get(singleDraft.duplicateOfCardId)!.title}》的子卡`
                      : `与已有卡片《${cardsById.get(singleDraft.duplicateOfCardId)!.title}》较相似${singleDraft.duplicateReason ? `：${singleDraft.duplicateReason}` : ''}`}
                  </span>
                </div>
                <div className="draft-dup-actions">
                  <button
                    type="button"
                    className="text-link xs"
                    onClick={() => {
                      const targetId = singleDraft.duplicateOfCardId!;
                      onMinimize();
                      onOpenCard(targetId);
                    }}
                  >
                    查看已有卡
                  </button>
                  <button
                    type="button"
                    className="text-link xs"
                    onClick={() =>
                      updateDraft(0, {
                        parentId:
                          singleDraft.parentId === singleDraft.duplicateOfCardId ? null : singleDraft.duplicateOfCardId,
                      })
                    }
                  >
                    {singleDraft.parentId === singleDraft.duplicateOfCardId ? '改为独立卡' : '转为子卡'}
                  </button>
                </div>
              </div>
            )}

            <label className="field">
              <span>任务标题 *</span>
              <input
                value={singleDraft.title}
                onChange={e => updateDraft(0, { title: e.target.value })}
                placeholder="任务标题"
              />
            </label>

            <label className="field">
              <span>任务文档（Markdown）</span>
              <textarea rows={4} value={singleDraft.body} onChange={e => updateDraft(0, { body: e.target.value })} />
            </label>

            <AttachmentPicker
              ref={attachmentPickerRef}
              projectId={project?.id ?? null}
              attachments={attachments}
              onChange={setAttachments}
              disabled={submitting}
            />

            <div className="field">
              <span>任务清单 ({singleDraft.checklist.length})</span>
              <div className="draft-checklist">
                {singleDraft.checklist.map(item => (
                  <div key={item.id} className="draft-check-row">
                    <CheckSquare size={14} className="muted" />
                    <input
                      value={item.text}
                      onChange={e => {
                        updateDraft(0, {
                          checklist: singleDraft.checklist.map(entry =>
                            entry.id === item.id ? { ...entry, text: e.target.value } : entry,
                          ),
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn xs"
                      aria-label="删除清单项"
                      onClick={() =>
                        updateDraft(0, { checklist: singleDraft.checklist.filter(entry => entry.id !== item.id) })
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
                <div className="draft-check-add">
                  <input
                    value={newCheckItem}
                    onChange={e => setNewCheckItem(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && newCheckItem.trim()) {
                        e.preventDefault();
                        updateDraft(0, {
                          checklist: [
                            ...singleDraft.checklist,
                            { id: createDraftClientId('check'), text: newCheckItem.trim() },
                          ],
                        });
                        setNewCheckItem('');
                      }
                    }}
                    placeholder="+ 添加任务清单项，回车追加…"
                  />
                  {newCheckItem.trim() && (
                    <button
                      type="button"
                      className="btn ghost xs"
                      onClick={() => {
                        updateDraft(0, {
                          checklist: [
                            ...singleDraft.checklist,
                            { id: createDraftClientId('check'), text: newCheckItem.trim() },
                          ],
                        });
                        setNewCheckItem('');
                      }}
                    >
                      <Plus size={12} /> 添加
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="form-row">
              <div className="field">
                <span>初始列</span>
                <Select
                  aria-label="初始列"
                  value={singleDraft.status}
                  onChange={v => updateDraft(0, { status: v })}
                  options={COLUMNS.map(c => ({ value: c.id, label: c.label, dotColor: c.dotColor }))}
                />
              </div>
              <div className="field">
                <span>优先级</span>
                <Select
                  aria-label="优先级"
                  value={singleDraft.priority}
                  onChange={v => updateDraft(0, { priority: v })}
                  options={PRIORITY_OPTIONS}
                />
              </div>
            </div>

            <label className="field">
              <span>标签（空格或逗号分隔）</span>
              <input
                value={singleDraft.tagsText}
                onChange={e => updateDraft(0, { tagsText: e.target.value })}
                placeholder="例如：前端 鉴权"
              />
            </label>

            {eligibleAgents.length > 0 && (
              <div className="field">
                <span>卡片默认 Agent</span>
                <div className="mention-picker">
                  {eligibleAgents.map(a => {
                    const selectedId =
                      singleDraft.defaultAgentId && eligibleAgentIds.has(singleDraft.defaultAgentId)
                        ? singleDraft.defaultAgentId
                        : defaultCardAgentId;
                    const active = selectedId === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={`picker-chip ${active ? 'active' : ''}`}
                        onClick={() => updateDraft(0, { defaultAgentId: a.id })}
                      >
                        <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                        {formatAgentChipLabel(a)}
                      </button>
                    );
                  })}
                </div>
                <small className="field-hint">点「执行」或移入「进行中」时自动唤醒</small>
              </div>
            )}

            <div className="modal-actions split">
              <button type="button" className="btn ghost" onClick={resetToInput}>
                ← 返回修改
              </button>
              <div className="modal-actions-right">
                <button type="button" className="btn ghost" onClick={onMinimize}>
                  收起到状态栏
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={submitting || !singleDraft.title.trim()}
                  onClick={() => void commitDrafts()}
                >
                  确认创建卡片
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ===== AI Mode: Step 2 Multi-Card Draft Review (Opt-in Split) ===== */}
        {mode === 'ai' && showDraftReview && drafts.length > 1 && (
          <div className="ai-stage">
            <p className="ai-hint">已拆分为 {drafts.length} 张草稿，可编辑或取消勾选</p>
            <div className="draft-list">
              {drafts.map((d, idx) => {
                const dupCard = d.duplicateOfCardId ? cardsById.get(d.duplicateOfCardId) : undefined;
                return (
                  <div key={d.id} className={`draft-card ${d.checked ? '' : 'unchecked'}`}>
                    <div className="draft-card-top">
                      <input
                        type="checkbox"
                        checked={d.checked}
                        onChange={e => updateDraft(idx, { checked: e.target.checked })}
                      />
                      <input
                        className="draft-title-input"
                        value={d.title}
                        onChange={e => updateDraft(idx, { title: e.target.value })}
                      />
                      {d.priority === 'high' && <span className="prio-pill high">高优</span>}
                    </div>
                    {d.body && <p className="draft-body">{d.body}</p>}
                    {d.checklist.length > 0 && (
                      <div className="draft-checklist-preview">
                        {d.checklist.map(c => (
                          <span key={c.id}>☐ {c.text}</span>
                        ))}
                      </div>
                    )}
                    {dupCard && (
                      <div className="draft-dup compact">
                        <span>
                          {d.parentId === dupCard.id
                            ? `已转为《${dupCard.title}》子卡`
                            : `与《${dupCard.title}》较相似`}
                        </span>
                        <button
                          type="button"
                          className="text-link xs"
                          onClick={() => updateDraft(idx, { parentId: d.parentId === dupCard.id ? null : dupCard.id })}
                        >
                          {d.parentId === dupCard.id ? '改为独立卡' : '转为子卡'}
                        </button>
                      </div>
                    )}
                    <div className="draft-meta-row">
                      <div className="draft-tags">
                        {d.tagsText
                          .split(/[,，\s]+/)
                          .filter(Boolean)
                          .map(t => (
                            <span key={t} className="tag-chip">
                              {t}
                            </span>
                          ))}
                      </div>
                      {eligibleAgents.length > 0 && (
                        <Select
                          aria-label="卡片默认 Agent"
                          value={
                            (d.defaultAgentId && eligibleAgentIds.has(d.defaultAgentId)
                              ? d.defaultAgentId
                              : defaultCardAgentId) ?? ''
                          }
                          onChange={v => updateDraft(idx, { defaultAgentId: v || null })}
                          className="meta-select"
                          placeholder="选择默认 Agent"
                          options={eligibleAgents.map(a => ({
                            value: a.id,
                            label: formatAgentChipLabel(a),
                            dotColor: a.online ? '#06d6a0' : '#eab308',
                          }))}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <AttachmentPicker
              ref={attachmentPickerRef}
              projectId={project?.id ?? null}
              attachments={attachments}
              onChange={setAttachments}
              disabled={submitting}
            />
            <div className="modal-actions split">
              <button type="button" className="btn ghost" onClick={resetToInput}>
                ← 返回修改
              </button>
              <div className="modal-actions-right">
                <button type="button" className="btn ghost" onClick={onMinimize}>
                  收起到状态栏
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={submitting || selectedDraftCount === 0}
                  onClick={() => void commitDrafts()}
                >
                  确认创建 ({selectedDraftCount} 张)
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ===== Manual Mode ===== */}
        {mode === 'manual' && (
          <form className="ai-stage" onSubmit={e => void submitManual(e)}>
            <label className="field">
              <span>任务标题 *</span>
              <input
                autoFocus
                required
                value={manualTitle}
                onChange={e => setManualTitle(e.target.value)}
                placeholder="一句明确的目标或想法即可，详细方案可交给 Agent 补充"
              />
            </label>
            <label className="field">
              <span>任务文档（可选）</span>
              <textarea
                rows={4}
                value={manualBody}
                onChange={e => setManualBody(e.target.value)}
                placeholder="补充背景或验收要点，支持 ⌘V 粘贴截图…"
              />
            </label>
            <AttachmentPicker
              ref={attachmentPickerRef}
              projectId={project?.id ?? null}
              attachments={attachments}
              onChange={setAttachments}
              disabled={submitting}
            />
            <div className="form-row">
              <div className="field">
                <span>初始列</span>
                <Select
                  aria-label="初始列"
                  value={manualStatus}
                  onChange={setManualStatus}
                  options={COLUMNS.map(c => ({ value: c.id, label: c.label, dotColor: c.dotColor }))}
                />
              </div>
              <div className="field">
                <span>优先级</span>
                <Select
                  aria-label="优先级"
                  value={manualPriority}
                  onChange={setManualPriority}
                  options={PRIORITY_OPTIONS}
                />
              </div>
            </div>
            <label className="field">
              <span>标签</span>
              <input value={manualTags} onChange={e => setManualTags(e.target.value)} placeholder="例如：前端 架构" />
            </label>
            {eligibleAgents.length > 0 && (
              <div className="field">
                <span>卡片默认 Agent</span>
                <div className="mention-picker">
                  {eligibleAgents.map(a => {
                    const selectedId =
                      manualDefaultAgentId && eligibleAgentIds.has(manualDefaultAgentId)
                        ? manualDefaultAgentId
                        : defaultCardAgentId;
                    const active = selectedId === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={`picker-chip ${active ? 'active' : ''}`}
                        onClick={() => setManualDefaultAgentId(a.id)}
                      >
                        <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                        {formatAgentChipLabel(a)}
                      </button>
                    );
                  })}
                </div>
                <small className="field-hint">点「执行」或移入「进行中」时自动唤醒</small>
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={onClose}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={submitting}>
                创建卡片
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
