import type {
  AgentInfo,
  AssistantStreamDelta,
  CardAttachment,
  CardStatus,
  CardSummary,
  Project,
  ProjectAssistantRun,
} from '@slate/contracts';
import { Loader2, Minimize2, SquareTerminal, X } from 'lucide-react';
import { type ClipboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentPickerHandle } from './AttachmentPicker';
import { api } from './api';
import { extractClipboardFiles } from './attachments-utils';
import { DriverGlyph } from './BrandMarks';
import { CREATE_CARD_MODE_STORAGE_KEY, type CreateCardMode, resolveCreateCardInitialMode } from './board-state';
import { filterEligibleAgentsForProject } from './card-drawer/utils';
import { AiDraftInputStage } from './create-card/AiDraftInputStage';
import { ManualCardForm } from './create-card/ManualCardForm';
import { MultiDraftReview } from './create-card/MultiDraftReview';
import { SingleDraftReview } from './create-card/SingleDraftReview';
import { cloneAttachmentsForProject, type EditableDraft, parseTagsText, toEditableDraft } from './create-card/shared';
import { useI18n } from './i18n';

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
  const { t } = useI18n();
  const eligibleAgents = useMemo(() => filterEligibleAgentsForProject(agents, project?.id), [agents, project?.id]);
  const eligibleAgentIds = useMemo(() => new Set(eligibleAgents.map(a => a.id)), [eligibleAgents]);
  const onlineAgents = useMemo(() => eligibleAgents.filter(a => a.online), [eligibleAgents]);
  const defaultDraftAgentId = useMemo(() => {
    if (project?.defaultAgentId && onlineAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return onlineAgents[0]?.id ?? '';
  }, [project?.defaultAgentId, onlineAgents]);

  const defaultCardAgentId = useMemo(() => {
    if (project?.defaultAgentId && eligibleAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return (onlineAgents[0] ?? eligibleAgents[0])?.id ?? null;
  }, [project?.defaultAgentId, eligibleAgents, onlineAgents]);

  const [mode, setMode] = useState<CreateCardMode>('ai');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiAgentId, setAiAgentId] = useState('');
  const [drafts, setDrafts] = useState<EditableDraft[]>([]);
  const [hydratedRunId, setHydratedRunId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<CardAttachment[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');

  const attachmentPickerRef = useRef<AttachmentPickerHandle>(null);
  const wasOpenRef = useRef(false);
  const cardsById = useMemo(() => new Map(cards.map(c => [c.id, c])), [cards]);
  const isRunning = draftRun?.status === 'queued' || draftRun?.status === 'running';
  const showDraftReview = mode === 'ai' && draftRun?.status === 'succeeded' && drafts.length > 0;
  const clarifyOnlyQuestion =
    mode === 'ai' && draftRun?.status === 'succeeded' && drafts.length === 0 && draftRun.result?.clarifyQuestion
      ? draftRun.result.clarifyQuestion
      : null;
  const showClarifyStage = Boolean(clarifyOnlyQuestion);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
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
  }, [open, onlineAgents.length, draftRun]);

  useEffect(() => {
    if (!aiAgentId || !onlineAgents.some(a => a.id === aiAgentId)) {
      if (aiAgentId !== defaultDraftAgentId) setAiAgentId(defaultDraftAgentId);
    }
  }, [aiAgentId, onlineAgents, defaultDraftAgentId]);

  useEffect(() => {
    if (draftRun?.status === 'succeeded' && draftRun.result && hydratedRunId !== draftRun.id) {
      setDrafts(draftRun.result.drafts.map(d => toEditableDraft(d, defaultCardAgentId, eligibleAgentIds)));
      setHydratedRunId(draftRun.id);
    }
  }, [draftRun, hydratedRunId, defaultCardAgentId, eligibleAgentIds]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (isRunning || showDraftReview || showClarifyStage) onMinimize();
      else onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isRunning, showDraftReview, showClarifyStage, onMinimize, onClose]);

  if (!open) return null;

  async function startAiDraft(promptText: string, allowMultipleCards = false, threadId?: string) {
    if (!project) return;
    const targetAgent = aiAgentId || defaultDraftAgentId;
    if (!targetAgent) {
      setLocalError(t('createCard.noOnlineAgentError'));
      return;
    }
    if (!promptText.trim()) {
      setLocalError(t('createCard.emptyPromptError'));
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
          ...(threadId ? { threadId } : {}),
          attachmentIds: attachments.map(a => a.id),
          options: {
            includeExistingCards: true,
            readWorkspace: Boolean(project.rootPath),
            allowMultipleCards,
          },
        }),
      });
      setHydratedRunId(null);
      setDrafts([]);
      onDraftRunChange(run);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : t('createCard.startDraftFailed'));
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
      setLocalError(err instanceof Error ? err.message : t('agent.cancelFailed'));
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
            color: draft.color,
            tags: parseTagsText(draft.tagsText),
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
      setLocalError(err instanceof Error ? err.message : t('createCard.createFailed'));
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
  const dismissHandler = isRunning || showDraftReview || showClarifyStage ? onMinimize : onClose;

  function submitClarifyAnswer(answer: string) {
    const trimmed = answer.trim();
    if (!trimmed) return;
    const basePrompt = aiPrompt.trim() || draftRun?.prompt.trim() || '';
    const nextPrompt = basePrompt ? `${basePrompt}\n\n${t('createCard.clarifyPrefix')}${trimmed}` : trimmed;
    setAiPrompt(nextPrompt);
    void startAiDraft(nextPrompt, false, draftRun?.threadId);
  }

  return (
    <div className="modal-overlay" onClick={dismissHandler}>
      <div
        className={`modal-card create-card-modal ${showDraftReview ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('createCard.dialogAria')}
        onClick={e => e.stopPropagation()}
        onPaste={handleModalPaste}
      >
        <div className="modal-head">
          <div className="mode-switch" role="tablist" aria-label={t('createCard.modeSwitchAria')}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'ai'}
              className={`mode-tab ${mode === 'ai' ? 'active' : ''}`}
              onClick={() => selectMode('ai')}
            >
              <SquareTerminal size={13} /> {t('createCard.modeAi')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'manual'}
              className={`mode-tab ${mode === 'manual' ? 'active' : ''}`}
              onClick={() => selectMode('manual')}
            >
              {t('createCard.modeManual')}
            </button>
          </div>
          <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={dismissHandler}>
            <X size={16} />
          </button>
        </div>

        {localError && <div className="banner danger">{localError}</div>}
        {mode === 'ai' && draftRun?.status === 'failed' && (
          <div className="banner danger">
            <span>{draftRun.errorMessage || t('createCard.generateFailedFallback')}</span>
          </div>
        )}

        {mode === 'ai' && isRunning && (
          <div className="ai-stage ai-running-stage">
            <div className="ai-running-hero" role="status" aria-live="polite">
              <span className="running-orbit-ring" aria-hidden="true" />
              <div className="ai-running-header">
                <div className="ai-running-avatar" aria-hidden="true">
                  <DriverGlyph variant={draftRun.driver} size={18} />
                </div>
                <strong className="ai-running-title">
                  {streamState?.stage === 'structuring'
                    ? t('createCard.structuringTitle', { agentName: draftRun.agentName })
                    : t('createCard.draftingTitle', { agentName: draftRun.agentName })}
                </strong>
              </div>

              <div className="ai-running-activity">
                <Loader2 size={13} className="spin" aria-hidden="true" />
                <span
                  className="ai-running-activity-text"
                  title={streamState?.activityText || draftRun.activityText || t('createCard.draftingHintFallback')}
                >
                  {streamState?.activityText || draftRun.activityText || t('createCard.draftingHintFallback')}
                </span>
              </div>

              {draftRun.prompt.trim() && (
                <p className="ai-running-prompt" title={draftRun.prompt}>
                  {draftRun.prompt}
                </p>
              )}
            </div>

            {streamState?.text ? (
              <p className="ai-stream-preview">
                {streamState.text}
                {streamState.stage === 'streaming' && <span className="stream-cursor" aria-hidden="true" />}
              </p>
            ) : (
              <div className="ai-draft-skeleton" aria-hidden="true">
                <div className="ai-draft-skeleton-head">
                  <span className="skeleton-line w-60" />
                  <span className="skeleton-pill" />
                </div>
                <span className="skeleton-line w-100" />
                <span className="skeleton-line w-75" />
                <div className="ai-draft-skeleton-foot">
                  <span className="skeleton-pill" />
                  <span className="skeleton-pill" />
                </div>
              </div>
            )}

            <div className="modal-actions ai-running-actions">
              <button type="button" className="btn ghost ai-running-cancel" onClick={() => void cancelAiRun()}>
                {t('createCard.cancelTask')}
              </button>
              <button type="button" className="btn" onClick={onMinimize}>
                <Minimize2 size={13} aria-hidden="true" />
                <span>{t('createCard.minimizeToStatusBar')}</span>
              </button>
            </div>
          </div>
        )}

        {mode === 'ai' && !isRunning && !showDraftReview && !showClarifyStage && (
          <AiDraftInputStage
            project={project}
            prompt={aiPrompt}
            onPromptChange={setAiPrompt}
            onlineAgents={onlineAgents}
            selectedAgentId={aiAgentId || defaultDraftAgentId}
            onSelectedAgentIdChange={setAiAgentId}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
            attachmentPickerRef={attachmentPickerRef}
            submitting={submitting}
            onStartDraft={() => void startAiDraft(aiPrompt, false)}
            onClose={onClose}
            onOpenAgents={onOpenAgents}
          />
        )}

        {mode === 'ai' && clarifyOnlyQuestion && draftRun && (
          <AiClarifyOnlyStage
            key={draftRun.id}
            reply={draftRun.result?.reply}
            clarifyQuestion={clarifyOnlyQuestion}
            submitting={submitting}
            onClarify={submitClarifyAnswer}
            onResetToInput={resetToInput}
            onMinimize={onMinimize}
          />
        )}

        {mode === 'ai' && singleDraft && (
          <SingleDraftReview
            key={draftRun?.id}
            draft={singleDraft}
            clarifyQuestion={draftRun?.result?.clarifyQuestion}
            splitSuggestion={draftRun?.result?.splitSuggestion}
            projectId={project?.id ?? null}
            cardsById={cardsById}
            agents={eligibleAgents}
            defaultCardAgentId={defaultCardAgentId}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
            attachmentPickerRef={attachmentPickerRef}
            submitting={submitting}
            onUpdateDraft={patch => updateDraft(0, patch)}
            onClarify={submitClarifyAnswer}
            onSplitToMultiple={() => void startAiDraft(aiPrompt, true)}
            onOpenDuplicateCard={cardId => {
              onMinimize();
              onOpenCard(cardId);
            }}
            onResetToInput={resetToInput}
            onMinimize={onMinimize}
            onCommit={() => void commitDrafts()}
          />
        )}

        {mode === 'ai' && showDraftReview && drafts.length > 1 && (
          <MultiDraftReview
            drafts={drafts}
            projectId={project?.id ?? null}
            cardsById={cardsById}
            agents={eligibleAgents}
            defaultCardAgentId={defaultCardAgentId}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
            attachmentPickerRef={attachmentPickerRef}
            submitting={submitting}
            onUpdateDraft={updateDraft}
            onResetToInput={resetToInput}
            onMinimize={onMinimize}
            onCommit={() => void commitDrafts()}
          />
        )}

        {mode === 'manual' && (
          <ManualCardForm
            key={initialStatus}
            initialStatus={initialStatus}
            project={project}
            agents={eligibleAgents}
            defaultCardAgentId={defaultCardAgentId}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
            attachmentPickerRef={attachmentPickerRef}
            submitting={submitting}
            onSubmittingChange={setSubmitting}
            onError={setLocalError}
            onClose={onClose}
            onCreated={onCreated}
          />
        )}
      </div>
    </div>
  );
}

interface AiClarifyOnlyStageProps {
  reply?: string;
  clarifyQuestion: string;
  submitting: boolean;
  onClarify: (answer: string) => void;
  onResetToInput: () => void;
  onMinimize: () => void;
}

function AiClarifyOnlyStage({
  reply,
  clarifyQuestion,
  submitting,
  onClarify,
  onResetToInput,
  onMinimize,
}: AiClarifyOnlyStageProps) {
  const { t } = useI18n();
  const [answer, setAnswer] = useState('');
  const trimmedReply = reply?.trim() ?? '';
  const showReply = Boolean(trimmedReply) && trimmedReply !== clarifyQuestion.trim();

  function submit() {
    if (!answer.trim() || submitting) return;
    onClarify(answer.trim());
  }

  return (
    <div className="ai-stage">
      {showReply && <p className="ai-stream-preview">{trimmedReply}</p>}
      <div className="draft-notice">
        <p>
          <strong>{t('createCard.clarifyTitle')}</strong>
          {clarifyQuestion}
        </p>
        <div className="draft-clarify-row">
          <input
            value={answer}
            autoFocus
            disabled={submitting}
            onChange={e => setAnswer(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={t('createCard.clarifyPlaceholder')}
          />
          <button type="button" className="btn xs" disabled={!answer.trim() || submitting} onClick={submit}>
            {t('createCard.redraft')}
          </button>
        </div>
      </div>

      <div className="modal-actions split">
        <button type="button" className="btn ghost" onClick={onResetToInput}>
          {t('createCard.backToEdit')}
        </button>
        <button type="button" className="btn ghost" onClick={onMinimize}>
          {t('createCard.minimizeToStatusBar')}
        </button>
      </div>
    </div>
  );
}
