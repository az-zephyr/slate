import http from 'node:http';
import type {
  AgentIdentity,
  AgentLoginProgress,
  AgentPresenceAck,
  AgentPresenceReport,
  AssistantRunProgressInput,
  AssistantRunStreamInput,
  CardDetail,
  CardEvent,
  ClaimedAssistantRunPayload,
  EventPage,
  ProcessingClearInput,
  ProcessingReportInput,
  Project,
  ProjectAssistantRun,
} from '@slate/contracts';
import type { Credential } from './local.js';

export type StreamFrame = { event: string; data: string };

export class BoardApi {
  readonly base: string;
  constructor(
    private readonly cred: Credential,
    private readonly fetcher: typeof fetch = fetch,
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
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      throw new Error(`看板 API ${response.status}: ${body.message ?? '请求失败'}`);
    }
    return (await response.json()) as T;
  }

  me() {
    return this.request<AgentIdentity>('/agents/me');
  }

  project(projectId: string) {
    return this.request<Project>(`/projects/${projectId}`);
  }

  card(cardId: string) {
    return this.request<CardDetail>(`/cards/${cardId}`);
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

  presence(report: AgentPresenceReport) {
    return this.request<AgentPresenceAck>('/agents/presence', {
      method: 'POST',
      body: JSON.stringify(report),
    });
  }

  loginProgress(requestId: string, body: AgentLoginProgress) {
    return this.request(`/agents/login/${requestId}/progress`, {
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
    const qs = this.cred.projectId ? `?projectId=${this.cred.projectId}` : '';
    const url = new URL(`${this.base}/events/stream${qs}`);
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        if (err && !signal.aborted) reject(err);
        else resolve();
      };
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: 'GET',
          headers: { authorization: `Bearer ${this.cred.token}`, accept: 'text/event-stream' },
        },
        res => {
          if (res.statusCode !== 200) {
            res.resume();
            done(new Error(`SSE 状态码 ${res.statusCode}`));
            return;
          }
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', chunk => {
            buf += chunk;
            for (let idx = buf.indexOf('\n\n'); idx >= 0; idx = buf.indexOf('\n\n')) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              let event = 'message';
              const dataLines: string[] = [];
              for (const line of block.split('\n')) {
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
              }
              if (dataLines.length) onFrame({ event, data: dataLines.join('\n') });
            }
          });
          res.on('end', () => done());
          res.on('error', err => done(err));
        },
      );
      const abort = () => {
        req.destroy();
        done();
      };
      signal.addEventListener('abort', abort, { once: true });
      req.on('error', err => done(err));
      req.end();
    });
  }
}
