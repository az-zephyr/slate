import { type AgentInfo, type CardAttachment, driverLabels, type Project } from '@slate/contracts';
import { SquareTerminal } from 'lucide-react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { useI18n } from '../i18n';
import { Select } from '../Select';

interface AiDraftInputStageProps {
  project: Project | null;
  prompt: string;
  onPromptChange: (value: string) => void;
  includeExistingCards: boolean;
  onIncludeExistingCardsChange: (checked: boolean) => void;
  readWorkspace: boolean;
  onReadWorkspaceChange: (checked: boolean) => void;
  onlineAgents: AgentInfo[];
  selectedAgentId: string;
  onSelectedAgentIdChange: (agentId: string) => void;
  attachments: CardAttachment[];
  onAttachmentsChange: Dispatch<SetStateAction<CardAttachment[]>>;
  attachmentPickerRef: RefObject<AttachmentPickerHandle | null>;
  submitting: boolean;
  onStartDraft: () => void;
  onClose: () => void;
  onOpenAgents: () => void;
}

export function AiDraftInputStage({
  project,
  prompt,
  onPromptChange,
  includeExistingCards,
  onIncludeExistingCardsChange,
  readWorkspace,
  onReadWorkspaceChange,
  onlineAgents,
  selectedAgentId,
  onSelectedAgentIdChange,
  attachments,
  onAttachmentsChange,
  attachmentPickerRef,
  submitting,
  onStartDraft,
  onClose,
  onOpenAgents,
}: AiDraftInputStageProps) {
  const { t } = useI18n();
  return (
    <div className="ai-stage">
      <label className="field">
        <span>{t('createCard.taskDescLabel')}</span>
        <textarea
          autoFocus
          rows={4}
          value={prompt}
          onChange={e => onPromptChange(e.target.value)}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !submitting) {
              e.preventDefault();
              onStartDraft();
            }
          }}
          placeholder={t('createCard.taskDescPlaceholder')}
        />
      </label>

      <AttachmentPicker
        ref={attachmentPickerRef}
        projectId={project?.id ?? null}
        attachments={attachments}
        onChange={onAttachmentsChange}
        disabled={submitting}
      />

      <div className="ai-options-bar">
        <div className="ai-checks">
          <label className="ai-check">
            <input
              type="checkbox"
              checked={includeExistingCards}
              onChange={e => onIncludeExistingCardsChange(e.target.checked)}
            />
            <span>{t('createCard.includeExistingCards')}</span>
          </label>
          {project?.rootPath && (
            <label className="ai-check">
              <input type="checkbox" checked={readWorkspace} onChange={e => onReadWorkspaceChange(e.target.checked)} />
              <span>{t('createCard.readWorkspace')}</span>
            </label>
          )}
        </div>

        {onlineAgents.length > 0 ? (
          <div className="ai-agent-inline">
            <Select
              aria-label={t('createCard.selectAgentAria')}
              value={selectedAgentId}
              onChange={onSelectedAgentIdChange}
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
            {t('createCard.noOnlineAgentStatus')}
          </button>
        )}
      </div>

      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={submitting || !prompt.trim() || onlineAgents.length === 0}
          onClick={onStartDraft}
        >
          <SquareTerminal size={14} /> {t('createCard.generateDraft')}
        </button>
      </div>
    </div>
  );
}
