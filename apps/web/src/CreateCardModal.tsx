import type {
  AgentInfo,
  AssistantStreamDelta,
  CardAttachment,
  CardStatus,
  CardSummary,
  Project,
  ProjectAssistantRun,
} from '@slate/contracts';
import { SquareTerminal, X } from 'lucide-react';
import { type ClipboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentPickerHandle } from './AttachmentPicker';
import { api } from './api';
import { extractClipboardFiles } from './attachments-utils';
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
  const [includeExistingCards, setIncludeExistingCards] = useState(true);
  const [readWorkspace, setReadWorkspace] = useState(true);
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
  const dismissHandler = isRunning || showDraftReview ? onMinimize : onClose;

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
          <div className="ai-running-box">
            <div className="ai-running-line">
              <span className="pulse-dot" />
              <strong>
                {streamState?.stage === 'structuring'
                  ? t('createCard.structuringTitle', { agentName: draftRun.agentName })
                  : t('createCard.draftingTitle', { agentName: draftRun.agentName })}
              </strong>
            </div>
            {streamState?.text ? (
              <p className="ai-stream-preview">
                {streamState.text}
                {streamState.stage === 'streaming' && <span className="stream-cursor" aria-hidden="true" />}
              </p>
            ) : (
              <p className="ai-hint">
                {streamState?.activityText || draftRun.activityText || t('createCard.draftingHintFallback')}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={() => void cancelAiRun()}>
                {t('createCard.cancelTask')}
              </button>
              <button type="button" className="btn" onClick={onMinimize}>
                {t('createCard.minimizeToStatusBar')}
              </button>
            </div>
          </div>
        )}

        {mode === 'ai' && !isRunning && !showDraftReview && (
          <AiDraftInputStage
            project={project}
            prompt={aiPrompt}
            onPromptChange={setAiPrompt}
            includeExistingCards={includeExistingCards}
            onIncludeExistingCardsChange={setIncludeExistingCards}
            readWorkspace={readWorkspace}
            onReadWorkspaceChange={setReadWorkspace}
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
            onClarify={answer => void startAiDraft(`${aiPrompt}\n\n${t('createCard.clarifyPrefix')}${answer}`, false)}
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
