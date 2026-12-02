import type { AssistantStreamDelta, CardAttachment } from '@slate/contracts';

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
    throw new ApiError(response.status, String(payload.message ?? `请求失败 (${response.status})`), payload);
  }
  return payload as T;
}

export async function uploadAttachment(options: {
  projectId: string;
  cardId?: string;
  file: File;
  filename?: string;
}): Promise<CardAttachment> {
  const qs = new URLSearchParams({
    projectId: options.projectId,
    filename: options.filename ?? options.file.name ?? 'attachment',
  });
  if (options.cardId) qs.set('cardId', options.cardId);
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
    throw new ApiError(response.status, String(payload.message ?? `上传失败 (${response.status})`), payload);
  }
  return payload as unknown as CardAttachment;
}

export function deleteAttachment(attachmentId: string): Promise<{ ok: true }> {
  return api<{ ok: true }>(`/attachments/${attachmentId}`, { method: 'DELETE' });
}

export function subscribeBoardStream(
  onUpdate: () => void,
  options?: { projectId?: string; onAssistantDelta?: (delta: AssistantStreamDelta) => void },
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
  return () => {
    window.clearTimeout(timer);
    es.close();
  };
}
