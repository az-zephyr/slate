import http from 'node:http';
import type {
  AgentIdentity,
  AgentLoginProgress,
  AgentLoginRequest,
  AgentPresenceAck,
  AgentPresenceReport,
  AssistantRunProgressInput,
  AssistantRunStreamInput,
  CardDetail,
  CardEvent,
  CardRunStepsAppendInput,
  ClaimedAssistantRunPayload,
  EventPage,
  ProcessingClearInput,
  ProcessingReportInput,
  Project,
  ProjectAssistantRun,
} from '@slate/contracts';
import type { Credential } from './local.js';

export type StreamFrame = { event: string; data: string };
export type AgentLoginProgressResponse = Omit<AgentLoginRequest, 'userCode' | 'verificationUri'>;

export class BoardApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BoardApiError';
  }
}

export function isCredentialInvalidError(error: unknown): boolean {
  return error instanceof BoardApiError && error.status === 401;
}

export class BoardApi {
  readonly base: string;
  constructor(
    private readonly cred: Credential,
    private readonly fetcher: typeof fetch = fetch,
    private readonly httpRequest: typeof http.request = http.request,
  ) {
    this.base = cred.apiBase;
  }

  private async request<T>(suffix: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetcher(`${this.base}${suffix}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.cred.token}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
      redirect: 'error',
      signal: init.signal ?? AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
      const rawMessage =
        body && typeof body === 'object' && typeof body.message === 'string' && body.message.trim()
          ? body.message
          : '请求失败';
      const safeMessage = this.cred.token ? rawMessage.replaceAll(this.cred.token, '[redacted]') : rawMessage;
      throw new BoardApiError(response.status, `看板 API ${response.status}: ${safeMessage}`);
    }
    return (await response.json()) as T;
  }

  me() {
    return this.request<AgentIdentity>('/agents/me');
  }

  project(projectId: string) {
    return this.request<Project>(`/projects/${projectId}`);
  }

  card(cardId: string, options?: { includeRevisions?: boolean; eventLimit?: number }) {
    const qs = new URLSearchParams();
    if (options?.includeRevisions !== undefined) {
      qs.set('includeRevisions', options.includeRevisions ? 'true' : 'false');
    }
    if (options?.eventLimit !== undefined) {
      qs.set('eventLimit', String(options.eventLimit));
    }
    const suffix = qs.size > 0 ? `/cards/${cardId}?${qs.toString()}` : `/cards/${cardId}`;
    return this.request<CardDetail>(suffix);
  }

  events(cursor: string, limit = 100) {
    const qs = new URLSearchParams({ cursor, limit: String(limit) });
    if (this.cred.projectId) qs.set('projectId', this.cred.projectId);
    return this.request<EventPage>(`/events?${qs.toString()}`);
  }

  comment(cardId: string, text: string, relatesTo?: string) {
    return this.request<CardEvent>(`/cards/${cardId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ text, ...(relatesTo ? { relatesTo } : {}) }),
    });
  }

  processing(cardId: string, body: ProcessingReportInput) {
    return this.request<{ ok: true }>(`/cards/${cardId}/processing`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  processingClear(cardId: string, body: ProcessingClearInput = {}) {
    return this.request<{ ok: true }>(`/cards/${cardId}/processing/clear`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  appendRunSteps(cardId: string, body: CardRunStepsAppendInput) {
    return this.request<{ ok: true; runId: string; stepCount: number; truncated: boolean }>(
      `/cards/${cardId}/runs/steps`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  presence(report: AgentPresenceReport) {
    return this.request<AgentPresenceAck>('/agents/presence', {
      method: 'POST',
      body: JSON.stringify(report),
    });
  }

  loginProgress(requestId: string, body: AgentLoginProgress) {
    return this.request<AgentLoginProgressResponse>(`/agents/login/${requestId}/progress`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  claimAssistantRun() {
    return this.request<{ claimed: ClaimedAssistantRunPayload | null }>('/agents/assistant-runs/claim', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  reportAssistantRunProgress(runId: string, body: AssistantRunProgressInput) {
    return this.request<ProjectAssistantRun>(`/agents/assistant-runs/${runId}/progress`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  streamAssistantRun(runId: string, body: AssistantRunStreamInput) {
    return this.request<{ ok: true }>(`/agents/assistant-runs/${runId}/stream`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  eventStream(signal: AbortSignal, onFrame: (frame: StreamFrame) => void): Promise<void> {
    const qs = this.cred.projectId ? `?${new URLSearchParams({ projectId: this.cred.projectId }).toString()}` : '';
    const url = new URL(`${this.base}/events/stream${qs}`);
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      let settled = false;
      let responseReceived = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        if (err && !signal.aborted) reject(err);
        else resolve();
      };
      const req = this.httpRequest(
        {
          hostname: url.hostname,
          port: url.port || undefined,
          path: url.pathname + url.search,
          method: 'GET',
          headers: { authorization: `Bearer ${this.cred.token}`, accept: 'text/event-stream' },
        },
        res => {
          responseReceived = true;
          if (res.statusCode !== 200) {
            res.resume();
            done(new BoardApiError(res.statusCode ?? 0, `SSE 状态码 ${res.statusCode}`));
            return;
          }
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buf = (buf + chunk).replaceAll('\r\n', '\n');
            for (let idx = buf.indexOf('\n\n'); idx >= 0; idx = buf.indexOf('\n\n')) {
              if (settled || signal.aborted) break;
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              let event = 'message';
              const dataLines: string[] = [];
              for (const line of block.split('\n')) {
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
              }
              if (dataLines.length) {
                try {
                  onFrame({ event, data: dataLines.join('\n') });
                } catch (err) {
                  req.destroy();
                  done(err instanceof Error ? err : new Error(String(err)));
                  return;
                }
              }
            }
          });
          res.on('end', () => done());
          res.on('close', () => done(res.complete ? undefined : new Error('SSE 连接中断')));
          res.on('error', err => done(err));
        },
      );
      const abort = () => {
        req.destroy();
        done();
      };
      signal.addEventListener('abort', abort, { once: true });
      req.on('error', err => done(err));
      req.on('close', () => {
        if (!responseReceived) done(new Error('SSE 连接中断'));
      });
      req.end();
    });
  }
}
