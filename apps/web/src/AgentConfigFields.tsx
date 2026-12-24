import type {
  AgentConfig,
  AgentDriverModelOption,
  AgentDriverModelsResponse,
  AgentEffort,
  DriverType,
} from '@slate/contracts';
import { RefreshCw } from 'lucide-react';
import { useId, useState } from 'react';
import { useI18n } from './i18n';

export const DRIVER_EFFORT_OPTIONS: Record<DriverType, readonly AgentEffort[]> = {
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  antigravity: [],
  'pi-agent': ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
};

const DRIVER_MODEL_PLACEHOLDERS: Record<DriverType, string> = {
  codex: 'gpt-5.4 / o3',
  'claude-code': 'sonnet / opus / claude-sonnet-4-6',
  antigravity: 'gemini-4-neon-medium',
  'pi-agent': 'gpt-5.4 / claude-sonnet-4-6',
};

export interface DriverModelProbeState {
  loading: boolean;
  data?: AgentDriverModelsResponse;
}

export function formatAgentConfigSummary(config?: AgentConfig | null): string[] {
  if (!config) return [];
  const chips: string[] = [];
  if (config.model) {
    chips.push(config.provider ? `${config.provider}/${config.model}` : config.model);
  } else if (config.provider) {
    chips.push(config.provider);
  }
  if (config.effort) {
    chips.push(config.effort);
  }
  return chips;
}

export function normalizeConfigDraft(config: AgentConfig, driver: DriverType): AgentConfig {
  const next: AgentConfig = {};
  const model = config.model?.trim();
  const provider = driver === 'pi-agent' ? config.provider?.trim() : undefined;
  const effort = DRIVER_EFFORT_OPTIONS[driver].length > 0 ? config.effort : undefined;
  if (model) next.model = model;
  if (effort) next.effort = effort;
  if (provider) next.provider = provider;
  return next;
}

const CUSTOM_MODEL_SENTINEL = '__custom__';

function modelOptionValue(option: AgentDriverModelOption): string {
  return option.provider ? `${option.provider}\0${option.id}` : option.id;
}

interface AgentConfigFieldsProps {
  driver: DriverType;
  value: AgentConfig;
  onChange: (next: AgentConfig) => void;
  probe?: DriverModelProbeState;
  onRefreshModels?: () => void;
  disabled?: boolean;
}

export function AgentConfigFields({
  driver,
  value,
  onChange,
  probe,
  onRefreshModels,
  disabled,
}: AgentConfigFieldsProps) {
  const { t } = useI18n();
  const baseId = useId();
  const modelInputId = `${baseId}-model`;
  const effortSelectId = `${baseId}-effort`;
  const providerInputId = `${baseId}-provider`;
  const [forceCustomModel, setForceCustomModel] = useState(false);

  const models = probe?.data?.models ?? [];
  const supportsProbe = probe?.data?.supported === true;
  const hasProbedModels = supportsProbe && models.length > 0;
  const currentKey =
    driver === 'pi-agent' && value.provider && value.model ? `${value.provider}\0${value.model}` : (value.model ?? '');
  const matchedOption = hasProbedModels
    ? models.find(m => modelOptionValue(m) === currentKey || (!value.provider && m.id === value.model))
    : undefined;
  const showCustomInput = !hasProbedModels || forceCustomModel || (Boolean(value.model) && !matchedOption);
  const selectValue = forceCustomModel
    ? CUSTOM_MODEL_SENTINEL
    : matchedOption
      ? modelOptionValue(matchedOption)
      : value.model
        ? CUSTOM_MODEL_SENTINEL
        : '';

  const effortOptions = DRIVER_EFFORT_OPTIONS[driver];
  const effortLabel = driver === 'pi-agent' ? t('agent.configThinking') : t('agent.configEffort');

  return (
    <div className="agent-config-fields">
      <div className="agent-form-field">
        <div className="agent-field-header">
          <label className="agent-field-label" htmlFor={modelInputId}>
            {t('agent.configModel')}
          </label>
          {supportsProbe && onRefreshModels && (
            <button
              type="button"
              className="agent-field-refresh"
              disabled={disabled || probe?.loading}
              onClick={onRefreshModels}
              title={t('agent.configRefreshModels')}
            >
              <RefreshCw size={11} className={probe?.loading ? 'spin' : undefined} />
              <span>{probe?.loading ? t('agent.configProbingModels') : t('agent.configRefreshModels')}</span>
            </button>
          )}
        </div>

        {hasProbedModels && (
          <select
            id={showCustomInput ? undefined : modelInputId}
            className="agent-form-input"
            value={selectValue}
            disabled={disabled}
            aria-label={t('agent.configModel')}
            onChange={e => {
              const picked = e.target.value;
              if (picked === '') {
                setForceCustomModel(false);
                onChange({ ...value, model: undefined, ...(driver === 'pi-agent' ? { provider: undefined } : {}) });
                return;
              }
              if (picked === CUSTOM_MODEL_SENTINEL) {
                setForceCustomModel(true);
                return;
              }
              setForceCustomModel(false);
              const found = models.find(m => modelOptionValue(m) === picked);
              if (found) {
                onChange({
                  ...value,
                  model: found.id,
                  ...(driver === 'pi-agent' ? { provider: found.provider } : {}),
                });
              }
            }}
          >
            <option value="">{t('agent.configDefaultOption')}</option>
            {models.map(m => (
              <option key={modelOptionValue(m)} value={modelOptionValue(m)}>
                {m.label ? (m.label === m.id ? m.id : `${m.label} (${m.id})`) : m.id}
              </option>
            ))}
            <option value={CUSTOM_MODEL_SENTINEL}>{t('agent.configCustomModelOption')}</option>
          </select>
        )}

        {showCustomInput && (
          <input
            id={modelInputId}
            type="text"
            className="agent-form-input"
            value={value.model ?? ''}
            disabled={disabled}
            placeholder={t('agent.configModelPlaceholder', { example: DRIVER_MODEL_PLACEHOLDERS[driver] })}
            aria-label={t('agent.configModel')}
            onChange={e => onChange({ ...value, model: e.target.value || undefined })}
          />
        )}

        {probe?.loading && !hasProbedModels && (
          <span className="agent-field-hint">{t('agent.configProbingModels')}</span>
        )}
        {!probe?.loading && probe?.data?.supported && probe.data.error && (
          <span className="agent-field-hint warn">{t('agent.configProbeFallback')}</span>
        )}
      </div>

      {(effortOptions.length > 0 || driver === 'pi-agent') && (
        <div className={driver === 'pi-agent' ? 'agent-form-row two-col' : 'agent-form-row'}>
          {effortOptions.length > 0 && (
            <div className="agent-form-field">
              <label className="agent-field-label" htmlFor={effortSelectId}>
                {effortLabel}
              </label>
              <select
                id={effortSelectId}
                className="agent-form-input"
                value={value.effort ?? ''}
                disabled={disabled}
                aria-label={effortLabel}
                onChange={e =>
                  onChange({
                    ...value,
                    effort: (e.target.value || undefined) as AgentEffort | undefined,
                  })
                }
              >
                <option value="">{t('agent.configDefaultOption')}</option>
                {effortOptions.map(level => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </div>
          )}

          {driver === 'pi-agent' && (
            <div className="agent-form-field">
              <label className="agent-field-label" htmlFor={providerInputId}>
                {t('agent.configProvider')}
              </label>
              <input
                id={providerInputId}
                type="text"
                className="agent-form-input"
                value={value.provider ?? ''}
                disabled={disabled}
                placeholder={t('agent.configProviderPlaceholder')}
                aria-label={t('agent.configProvider')}
                onChange={e => onChange({ ...value, provider: e.target.value || undefined })}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
