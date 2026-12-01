import type { AssistantStreamDelta } from '@slate/contracts';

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
