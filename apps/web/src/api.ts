import type {
  AssistantStreamDelta,
  AttachmentPreview,
  CardAgentRun,
  CardAttachment,
  CardGitFileDiff,
  CardGitSummary,
  CardRunStepStreamEvent,
  LocalDirectoryPickResult,
} from '@slate/contracts';
import { translate } from './i18n';

export const AUTH_REQUIRED_EVENT = 'slate:auth-required';

export function isLocalHostClient(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function notifyAuthRequired(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/v1${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) {
      notifyAuthRequired();
    }
    throw new ApiError(
      response.status,
      String(payload.message ?? translate('common.requestFailed', { status: response.status })),
      payload,
    );
  }
  return payload as T;
}

export async function uploadAttachment(options: {
  projectId: string;
  cardId?: string;
  imagesOnly?: boolean;
  file: File;
  filename?: string;
}): Promise<CardAttachment> {
  const qs = new URLSearchParams({
    projectId: options.projectId,
    filename: options.filename ?? options.file.name ?? 'attachment',
  });
  if (options.cardId) qs.set('cardId', options.cardId);
  if (options.imagesOnly === true) qs.set('imagesOnly', '1');
  if (options.file.type) qs.set('mimeType', options.file.type);

  const response = await fetch(`/v1/attachments?${qs.toString()}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
    },
    body: options.file,
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401) {
      notifyAuthRequired();
    }
    throw new ApiError(
      response.status,
      String(payload.message ?? translate('attachment.uploadFailedStatus', { status: response.status })),
      payload,
    );
  }
  return payload as unknown as CardAttachment;
}

export async function cloneAttachments(projectId: string, attachmentIds: string[]): Promise<CardAttachment[]> {
  const res = await api<{ attachments: CardAttachment[] }>('/attachments/clone', {
    method: 'POST',
    body: JSON.stringify({ projectId, attachmentIds }),
  });
  return res.attachments;
}

export function previewAttachment(attachmentId: string): Promise<AttachmentPreview> {
  return api<AttachmentPreview>(`/attachments/${attachmentId}/preview`);
}

export function revealAttachment(attachmentId: string): Promise<{ ok: true; localPath: string }> {
  return api<{ ok: true; localPath: string }>(`/attachments/${attachmentId}/reveal`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function pickLocalDirectory(initialPath?: string): Promise<LocalDirectoryPickResult> {
  return api<LocalDirectoryPickResult>('/local/pick-directory', {
    method: 'POST',
    body: JSON.stringify(initialPath?.trim() ? { initialPath: initialPath.trim() } : {}),
  });
}

export function revealCardOutput(cardId: string, outputId: string): Promise<{ ok: true; localPath: string }> {
  return api<{ ok: true; localPath: string }>(`/cards/${cardId}/outputs/${outputId}/reveal`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function deleteCardOutput(cardId: string, outputId: string): Promise<{ ok: true }> {
  return api<{ ok: true }>(`/cards/${cardId}/outputs/${outputId}`, {
    method: 'DELETE',
  });
}

export function deleteAttachment(attachmentId: string): Promise<{ ok: true }> {
  return api<{ ok: true }>(`/attachments/${attachmentId}`, { method: 'DELETE' });
}

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
}

export type RemoteAccessMode = 'lan' | 'quick';

export interface RemoteTunnelStatus {
  status: 'stopped' | 'starting' | 'running' | 'error';
  mode: RemoteAccessMode | null;
  publicUrl: string | null;
  accessToken: string | null;
  error: string | null;
  startedAt: string | null;
  canControl: boolean;
}

export function getAuthStatus(): Promise<AuthStatus> {
  return api<AuthStatus>('/auth/status');
}

export function loginWithAccessToken(token: string): Promise<{ ok: true }> {
  return api<{ ok: true }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export function logoutSession(): Promise<{ ok: true }> {
  return api<{ ok: true }>('/auth/logout', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function getRemoteTunnelStatus(): Promise<RemoteTunnelStatus> {
  return api<RemoteTunnelStatus>('/remote/tunnel');
}

export function startRemoteTunnel(mode: RemoteAccessMode = 'quick'): Promise<RemoteTunnelStatus> {
  return api<RemoteTunnelStatus>('/remote/tunnel/start', {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });
}

export function stopRemoteTunnel(): Promise<RemoteTunnelStatus> {
  return api<RemoteTunnelStatus>('/remote/tunnel/stop', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function listCardRuns(cardId: string, limit = 15, signal?: AbortSignal): Promise<{ runs: CardAgentRun[] }> {
  return api<{ runs: CardAgentRun[] }>(`/cards/${cardId}/runs?limit=${limit}`, { signal });
}

export function getCardGitSummary(cardId: string, signal?: AbortSignal): Promise<CardGitSummary> {
  return api<CardGitSummary>(`/cards/${cardId}/git`, { signal });
}

export function getCardGitFileDiff(cardId: string, filePath: string, signal?: AbortSignal): Promise<CardGitFileDiff> {
  const qs = new URLSearchParams({ path: filePath });
  return api<CardGitFileDiff>(`/cards/${cardId}/git/diff?${qs.toString()}`, { signal });
}

export function subscribeBoardStream(
  onUpdate: () => void,
  options?: {
    projectId?: string;
    onAssistantDelta?: (delta: AssistantStreamDelta) => void;
    onCardRunStep?: (event: CardRunStepStreamEvent) => void;
  },
) {
  const qs = options?.projectId ? `?projectId=${encodeURIComponent(options.projectId)}` : '';
  const es = new EventSource(`/v1/events/stream${qs}`);
  let timer: number | undefined;
  const trigger = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(onUpdate, 120);
  };
  es.addEventListener('wake', trigger);
  es.addEventListener('board_updated', trigger);
  if (options?.onAssistantDelta) {
    const onDelta = options.onAssistantDelta;
    es.addEventListener('assistant_delta', event => {
      try {
        onDelta(JSON.parse((event as MessageEvent<string>).data) as AssistantStreamDelta);
      } catch {
        // Ignore malformed delta payload
      }
    });
  }
  if (options?.onCardRunStep) {
    const onStep = options.onCardRunStep;
    es.addEventListener('card_run_step', event => {
      try {
        onStep(JSON.parse((event as MessageEvent<string>).data) as CardRunStepStreamEvent);
      } catch {
        // Ignore malformed run step payload
      }
    });
  }
  return () => {
    window.clearTimeout(timer);
    es.close();
  };
}
