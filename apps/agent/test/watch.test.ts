import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardApiError, type StreamFrame } from '../src/api.js';
import { type WatchAssistant, type WatchableLoop, type WatchPresence, watchEvents } from '../src/watch.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('watchEvents', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('drains on startup, routes SSE frames and commands, and cleans timers on abort', async () => {
    let ticks = 0;
    let inFlightTicks = 0;
    let maxConcurrentTicks = 0;
    const firstWakeGate = deferred<void>();
    const abortedCards: string[] = [];
    const connections: boolean[] = [];
    let presenceCommands = 0;
    let assistantTriggers = 0;
    const abortedRuns: string[] = [];

    const loop: WatchableLoop = {
      async tick() {
        ticks += 1;
        inFlightTicks += 1;
        maxConcurrentTicks = Math.max(maxConcurrentTicks, inFlightTicks);
        try {
          // Startup drain does 2 ticks (true -> false)
          if (ticks === 1) return true;
          if (ticks === 3) {
            await firstWakeGate.promise;
          }
          return false;
        } finally {
          inFlightTicks -= 1;
        }
      },
      abortCard(cardId) {
        abortedCards.push(cardId);
      },
    };

    const presence: WatchPresence = {
      connectionChanged(connected) {
        connections.push(connected);
      },
      command() {
        presenceCommands += 1;
      },
    };

    const assistant: WatchAssistant = {
      trigger() {
        assistantTriggers += 1;
      },
      abortRun(runId) {
        abortedRuns.push(runId);
      },
    };

    let emitFrame!: (frame: StreamFrame) => void;
    const streamOpened = deferred<void>();

    const openStream = vi.fn(async (signal: AbortSignal, onFrame: (frame: StreamFrame) => void) => {
      emitFrame = onFrame;
      streamOpened.resolve();
      await new Promise<void>(resolve => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });

    const controller = new AbortController();
    const running = watchEvents(loop, openStream, controller.signal, undefined, presence, assistant);

    await streamOpened.promise;
    // Startup drained 2 ticks (true, false) and triggered assistant once
    expect(ticks).toBe(2);
    expect(assistantTriggers).toBe(1);

    // ready -> marks connected, triggers assistant, drains loop (enters tick #3 and waits on gate)
    emitFrame({ event: 'ready', data: '' });
    expect(connections).toEqual([true]);
    expect(assistantTriggers).toBe(2);

    // Concurrent wake frames while draining must coalesce without overlapping tick()
    emitFrame({ event: 'wake', data: '' });
    emitFrame({ event: 'wake', data: '' });
    firstWakeGate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(maxConcurrentTicks).toBe(1);
    expect(ticks).toBe(4);

    // Command routing
    emitFrame({ event: 'command', data: JSON.stringify({ command: 'stop-agent', cardId: 'card-1' }) });
    emitFrame({ event: 'command', data: JSON.stringify({ command: 'assistant-run' }) });
    emitFrame({ event: 'command', data: JSON.stringify({ command: 'stop-assistant-run', runId: 'run-9' }) });
    emitFrame({ event: 'command', data: JSON.stringify({ command: 'login-request' }) });
    emitFrame({ event: 'command', data: 'null' });
    emitFrame({ event: 'command', data: '{not-json' });

    expect(abortedCards).toEqual(['card-1']);
    expect(assistantTriggers).toBe(3);
    expect(abortedRuns).toEqual(['run-9']);
    expect(presenceCommands).toBe(3);

    // loop.onIdle re-drains
    loop.onIdle?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(ticks).toBe(5);

    controller.abort();
    await running;
    expect(connections).toEqual([true, false]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bumps stale timer on frames, aborts stale streams, ignores late frames, and reconnects', async () => {
    let ticks = 0;
    const loop: WatchableLoop = {
      async tick() {
        ticks += 1;
        return false;
      },
      abortCard() {},
    };

    const connections: boolean[] = [];
    let presenceCommands = 0;
    const presence: WatchPresence = {
      connectionChanged(connected) {
        connections.push(connected);
      },
      command() {
        presenceCommands += 1;
      },
    };

    const attemptFrames: Array<(frame: StreamFrame) => void> = [];
    const attemptAborted: boolean[] = [];
    const secondOpened = deferred<void>();

    const openStream = vi.fn(async (signal: AbortSignal, onFrame: (frame: StreamFrame) => void) => {
      const idx = attemptFrames.length;
      attemptFrames.push(onFrame);
      attemptAborted.push(false);
      if (idx === 1) secondOpened.resolve();
      await new Promise<void>(resolve => {
        if (signal.aborted) {
          attemptAborted[idx] = true;
          return resolve();
        }
        signal.addEventListener(
          'abort',
          () => {
            attemptAborted[idx] = true;
            resolve();
          },
          { once: true },
        );
      });
    });

    const controller = new AbortController();
    const running = watchEvents(loop, openStream, controller.signal, undefined, presence);
    await vi.advanceTimersByTimeAsync(0);
    expect(openStream).toHaveBeenCalledTimes(1);

    // Heartbeat frame at 20s resets the 35s stale timer
    await vi.advanceTimersByTimeAsync(20_000);
    attemptFrames[0]!({ event: 'ready', data: '' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(attemptAborted[0]).toBe(false);

    // 15s later (35s since last frame) the stale timer aborts attempt 1
    await vi.advanceTimersByTimeAsync(15_000);
    expect(attemptAborted[0]).toBe(true);
    expect(connections).toEqual([true, false]);

    // Late frame emitted on the aborted stream must be ignored and not leak a timer
    attemptFrames[0]!({ event: 'command', data: '{}' });
    expect(presenceCommands).toBe(0);

    // After 1.5s backoff, watchEvents drains and opens attempt 2
    const ticksBeforeReconnect = ticks;
    await vi.advanceTimersByTimeAsync(1_500);
    await secondOpened.promise;
    expect(openStream).toHaveBeenCalledTimes(2);
    expect(ticks).toBeGreaterThan(ticksBeforeReconnect);

    controller.abort();
    await running;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts immediately during reconnect backoff and logs fallback drain errors', async () => {
    const logs: string[] = [];
    let shouldFailTick = false;
    let ticks = 0;
    let assistantTriggers = 0;

    const loop: WatchableLoop = {
      async tick() {
        ticks += 1;
        if (shouldFailTick) throw new Error('network down');
        return false;
      },
      abortCard() {},
    };

    const assistant: WatchAssistant = {
      trigger() {
        assistantTriggers += 1;
      },
      abortRun() {},
    };

    let calls = 0;
    const streamReady = deferred<void>();
    const openStream = vi.fn(async (signal: AbortSignal) => {
      calls += 1;
      if (calls === 1) {
        streamReady.resolve();
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return;
      }
      throw new Error('sse failed');
    });

    // Part 1: fallback 30s interval triggers drain + assistant and logs tick errors
    const ctrl1 = new AbortController();
    const run1 = watchEvents(loop, openStream, ctrl1.signal, msg => logs.push(msg), undefined, assistant);
    await streamReady.promise;
    shouldFailTick = true;

    await vi.advanceTimersByTimeAsync(30_000);
    expect(logs).toEqual(['拉取事件暂失败，稍后重试']);
    expect(assistantTriggers).toBe(2);

    ctrl1.abort();
    await run1;
    expect(vi.getTimerCount()).toBe(0);

    // Part 2: aborting during 1.5s reconnect delay exits immediately without waiting or opening another stream
    shouldFailTick = false;
    const ticksBefore = ticks;
    const ctrl2 = new AbortController();
    const run2 = watchEvents(loop, openStream, ctrl2.signal);
    await vi.advanceTimersByTimeAsync(0);
    // openStream threw on attempt 2 and entered the 1.5s backoff
    expect(calls).toBe(2);

    let resolved = false;
    void run2.then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(resolved).toBe(false);

    ctrl2.abort();
    await run2;
    expect(resolved).toBe(true);
    expect(calls).toBe(2);
    expect(ticks).toBe(ticksBefore + 1); // only startup drain, no post-abort drain
    expect(vi.getTimerCount()).toBe(0);
  });

  it('invokes onCredentialInvalid and stops on 401 from stream/tick or agent-deleted command', async () => {
    const logs: string[] = [];
    let invalidated = 0;
    const ctrl1 = new AbortController();
    const loop401: WatchableLoop = {
      async tick() {
        throw new BoardApiError(401, '看板 API 401: Agent credential is invalid or has been deleted');
      },
      abortCard() {},
    };
    const openStream401 = vi.fn(async () => {
      throw new BoardApiError(401, 'SSE 状态码 401');
    });

    await watchEvents(
      loop401,
      openStream401,
      ctrl1.signal,
      msg => logs.push(msg),
      undefined,
      undefined,
      () => {
        invalidated += 1;
        ctrl1.abort();
      },
    );
    expect(invalidated).toBe(1);
    expect(openStream401).not.toHaveBeenCalled();
    expect(logs).toEqual([]);

    // SSE 401 exits loop immediately without waiting for reconnect
    const ctrl2 = new AbortController();
    const okLoop: WatchableLoop = {
      async tick() {
        return false;
      },
      abortCard() {},
    };
    await watchEvents(
      okLoop,
      openStream401,
      ctrl2.signal,
      msg => logs.push(msg),
      undefined,
      undefined,
      () => {
        invalidated += 1;
        ctrl2.abort();
      },
    );
    expect(invalidated).toBe(2);
    expect(openStream401).toHaveBeenCalledTimes(1);

    // agent-deleted command triggers onCredentialInvalid immediately
    const ctrl3 = new AbortController();
    const ready = deferred<void>();
    let emit!: (frame: StreamFrame) => void;
    const run3 = watchEvents(
      okLoop,
      async (signal, onFrame) => {
        emit = onFrame;
        ready.resolve();
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      ctrl3.signal,
      msg => logs.push(msg),
      undefined,
      undefined,
      () => {
        invalidated += 1;
        ctrl3.abort();
      },
    );
    await ready.promise;
    emit({ event: 'command', data: JSON.stringify({ command: 'agent-deleted', agentId: 'a1' }) });
    await run3;
    expect(invalidated).toBe(3);
    expect(logs).toEqual([]);
  });
});
