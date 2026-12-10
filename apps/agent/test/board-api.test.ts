import { EventEmitter } from 'node:events';
import type http from 'node:http';
import type { AgentLoginRequest } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { type AgentLoginProgressResponse, BoardApi, BoardApiError, type StreamFrame } from '../src/api.js';
import type { Credential } from '../src/local.js';

const baseCred: Credential = {
  apiBase: 'http://127.0.0.1:3100/v1',
  token: 'secret-token-1234567890',
  agentId: '11111111-1111-4111-8111-111111111111',
  name: 'Codex',
  driver: 'codex',
  projectId: '22222222-2222-4222-8222-222222222222',
};

class MockIncomingMessage extends EventEmitter {
  statusCode: number;
  complete = false;
  resumed = false;
  encoding?: BufferEncoding;

  constructor(statusCode = 200) {
    super();
    this.statusCode = statusCode;
  }

  setEncoding(encoding: BufferEncoding) {
    this.encoding = encoding;
    return this;
  }

  resume() {
    this.resumed = true;
    return this;
  }
}

class MockClientRequest extends EventEmitter {
  destroyed = false;
  ended = false;

  destroy() {
    this.destroyed = true;
    return this;
  }

  end() {
    this.ended = true;
    return this;
  }
}

function createMockHttpRequest(
  handler: (options: http.RequestOptions, req: MockClientRequest, respond: (res: MockIncomingMessage) => void) => void,
) {
  let lastOptions: http.RequestOptions | undefined;
  let lastReq: MockClientRequest | undefined;
  let calls = 0;

  const mock = ((options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void): http.ClientRequest => {
    calls++;
    lastOptions = options;
    const req = new MockClientRequest();
    lastReq = req;
    const respond = (res: MockIncomingMessage) => {
      callback?.(res as unknown as http.IncomingMessage);
    };
    queueMicrotask(() => handler(options, req, respond));
    return req as unknown as http.ClientRequest;
  }) as unknown as typeof http.request;

  return {
    mock,
    get calls() {
      return calls;
    },
    get lastOptions() {
      return lastOptions;
    },
    get lastReq() {
      return lastReq;
    },
  };
}

describe('BoardApi', () => {
  it('redacts Bearer token in API error messages and handles null/non-JSON error bodies', async () => {
    const responses = [
      new Response(
        JSON.stringify({
          message: `无效凭据 Bearer ${baseCred.token} (token=${baseCred.token})`,
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
      new Response('null', { status: 500, headers: { 'content-type': 'application/json' } }),
      new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
      new Response(JSON.stringify({ message: '   ' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    ];

    const calls: { url: string; init?: RequestInit }[] = [];
    const api = new BoardApi(baseCred, async (input, init) => {
      calls.push({ url: String(input), init });
      return responses.shift()!;
    });

    await expect(api.me()).rejects.toThrow('看板 API 401: 无效凭据 Bearer [redacted] (token=[redacted])');
    await expect(api.me()).rejects.toThrow('看板 API 500: 请求失败');
    await expect(api.me()).rejects.toThrow('看板 API 502: 请求失败');
    await expect(api.me()).rejects.toMatchObject({ status: 400, message: '看板 API 400: 请求失败' });
    const notFoundApi = new BoardApi(
      baseCred,
      async () => new Response(JSON.stringify({ message: '卡片不存在' }), { status: 404 }),
    );
    await expect(notFoundApi.card('missing')).rejects.toBeInstanceOf(BoardApiError);

    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${baseCred.token}`);
    expect(headers['content-type']).toBeUndefined();
    expect(calls[0]?.init?.redirect).toBe('error');
  });

  it('returns typed AgentLoginProgressResponse from loginProgress', async () => {
    const now = '2026-12-02T15:00:00.000Z';
    const expected: AgentLoginProgressResponse = {
      id: '33333333-3333-4333-8333-333333333333',
      status: 'waiting_user',
      expiresAt: '2026-12-02T15:15:00.000Z',
      message: '请在官方页面输入验证码完成登录',
      createdAt: now,
      updatedAt: now,
    };
    const requests: { url: string; method?: string; body?: string; contentType?: string }[] = [];
    const api = new BoardApi(baseCred, async (input, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      requests.push({
        url: String(input),
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
        contentType: headers?.['content-type'],
      });
      return new Response(JSON.stringify(expected), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const result: AgentLoginProgressResponse = await api.loginProgress(expected.id, {
      status: 'waiting_user',
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-1234',
      expiresAt: expected.expiresAt,
      message: expected.message,
    });
    const asLoginRequest: AgentLoginRequest = result;

    expect(asLoginRequest).toEqual(expected);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(`${baseCred.apiBase}/agents/login/${expected.id}/progress`);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.contentType).toBe('application/json');
  });

  it('parses LF and split-chunk CRLF SSE frames with auth headers and projectId query', async () => {
    const httpMock = createMockHttpRequest((_opts, _req, respond) => {
      const res = new MockIncomingMessage(200);
      respond(res);
      res.emit('data', ': keepalive\r\n\r\n');
      res.emit('data', 'event: ready\r');
      res.emit('data', '\ndata: {"ok":true}\r\n\r');
      res.emit('data', '\nevent: wake\ndata: line1\ndata: line2\n\n');
      res.emit('data', 'data: default-event\r\n\r\n');
      res.complete = true;
      res.emit('end');
      res.emit('close');
    });

    const api = new BoardApi(baseCred, fetch, httpMock.mock);
    const frames: StreamFrame[] = [];
    await api.eventStream(new AbortController().signal, frame => frames.push(frame));

    expect(frames).toEqual([
      { event: 'ready', data: '{"ok":true}' },
      { event: 'wake', data: 'line1\nline2' },
      { event: 'message', data: 'default-event' },
    ]);
    expect(httpMock.lastOptions?.hostname).toBe('127.0.0.1');
    expect(httpMock.lastOptions?.port).toBe('3100');
    expect(httpMock.lastOptions?.path).toBe(`/v1/events/stream?projectId=${baseCred.projectId}`);
    expect(httpMock.lastOptions?.headers).toEqual({
      authorization: `Bearer ${baseCred.token}`,
      accept: 'text/event-stream',
    });
  });

  it('rejects when SSE stream closes abruptly without end or before receiving response', async () => {
    const midStreamDrop = createMockHttpRequest((_opts, _req, respond) => {
      const res = new MockIncomingMessage(200);
      respond(res);
      res.emit('data', 'event: ready\ndata: {}\n\n');
      res.complete = false;
      res.emit('close');
    });
    const api1 = new BoardApi(baseCred, fetch, midStreamDrop.mock);
    const received: StreamFrame[] = [];
    await expect(api1.eventStream(new AbortController().signal, f => received.push(f))).rejects.toThrow('SSE 连接中断');
    expect(received).toEqual([{ event: 'ready', data: '{}' }]);

    const preResponseDrop = createMockHttpRequest((_opts, req) => {
      req.emit('close');
    });
    const api2 = new BoardApi(baseCred, fetch, preResponseDrop.mock);
    await expect(api2.eventStream(new AbortController().signal, () => {})).rejects.toThrow('SSE 连接中断');
  });

  it('rejects non-200 SSE responses after draining and handles clean abort', async () => {
    let failedRes: MockIncomingMessage | undefined;
    const non200 = createMockHttpRequest((_opts, _req, respond) => {
      failedRes = new MockIncomingMessage(503);
      respond(failedRes);
    });
    const api1 = new BoardApi(baseCred, fetch, non200.mock);
    await expect(api1.eventStream(new AbortController().signal, () => {})).rejects.toThrow('SSE 状态码 503');
    expect(failedRes?.resumed).toBe(true);

    const preAborted = new AbortController();
    preAborted.abort();
    const unusedHttp = createMockHttpRequest(() => {});
    const api2 = new BoardApi(baseCred, fetch, unusedHttp.mock);
    await api2.eventStream(preAborted.signal, () => {});
    expect(unusedHttp.calls).toBe(0);

    const midAbort = new AbortController();
    const midAbortHttp = createMockHttpRequest((_opts, _req, respond) => {
      const res = new MockIncomingMessage(200);
      respond(res);
      res.emit('data', 'event: ready\ndata: 1\n\nevent: wake\ndata: 2\n\n');
    });
    const api3 = new BoardApi(baseCred, fetch, midAbortHttp.mock);
    const frames: StreamFrame[] = [];
    await api3.eventStream(midAbort.signal, frame => {
      frames.push(frame);
      midAbort.abort();
    });
    expect(frames).toEqual([{ event: 'ready', data: '1' }]);
    expect(midAbortHttp.lastReq?.destroyed).toBe(true);
  });

  it('passes includeRevisions and eventLimit query options on card()', async () => {
    const urls: string[] = [];
    const api = new BoardApi(baseCred, async input => {
      urls.push(String(input));
      return new Response(JSON.stringify({ id: 'card-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    await api.card('card-1');
    await api.card('card-1', { includeRevisions: false });
    await api.card('card-1', { includeRevisions: false, eventLimit: 30 });

    expect(urls).toEqual([
      `${baseCred.apiBase}/cards/card-1`,
      `${baseCred.apiBase}/cards/card-1?includeRevisions=false`,
      `${baseCred.apiBase}/cards/card-1?includeRevisions=false&eventLimit=30`,
    ]);
  });
});
