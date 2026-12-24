import { isCredentialInvalidError, type StreamFrame } from './api.js';

export interface WatchableLoop {
  tick(): Promise<boolean>;
  abortCard(cardId: string): void;
  onIdle?: () => void;
}

export interface WatchPresence {
  connectionChanged(sseConnected: boolean): void;
  command(): void;
  syncProfile?(): void;
}

export interface WatchAssistant {
  trigger(): void;
  abortRun(runId: string): void;
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

export async function watchEvents(
  loop: WatchableLoop,
  openStream: (signal: AbortSignal, onFrame: (frame: StreamFrame) => void) => Promise<void>,
  signal: AbortSignal,
  log: (msg: string) => void = () => {},
  presence?: WatchPresence,
  assistant?: WatchAssistant,
  onCredentialInvalid?: () => void,
) {
  let dirty = false;
  let draining = false;
  const drain = async () => {
    dirty = true;
    if (draining) return;
    draining = true;
    try {
      while (dirty && !signal.aborted) {
        dirty = false;
        let more = true;
        while (more && !signal.aborted) {
          more = await loop.tick();
        }
      }
    } catch (err) {
      if (isCredentialInvalidError(err)) {
        onCredentialInvalid?.();
        return;
      }
      if (!signal.aborted) log('拉取事件暂失败，稍后重试');
    } finally {
      draining = false;
    }
  };

  loop.onIdle = () => {
    void drain();
  };
  await drain();
  assistant?.trigger();

  const fallback = setInterval(() => {
    void drain();
    assistant?.trigger();
  }, 30_000);

  try {
    while (!signal.aborted) {
      const attempt = new AbortController();
      let staleTimer: ReturnType<typeof setTimeout> | undefined;
      const bump = () => {
        clearTimeout(staleTimer);
        staleTimer = setTimeout(() => attempt.abort(), 35_000);
      };
      const combined = AbortSignal.any([signal, attempt.signal]);
      bump();
      try {
        await openStream(combined, frame => {
          if (combined.aborted) return;
          bump();
          if (frame.event === 'ready') {
            presence?.connectionChanged(true);
            void drain();
            assistant?.trigger();
          } else if (frame.event === 'wake') {
            void drain();
          } else if (frame.event === 'command') {
            try {
              const payload = JSON.parse(frame.data) as { command?: string; cardId?: string; runId?: string } | null;
              if (payload && typeof payload === 'object') {
                if (payload.command === 'stop-agent' && payload.cardId) loop.abortCard(payload.cardId);
                else if (payload.command === 'assistant-run') assistant?.trigger();
                else if (payload.command === 'stop-assistant-run' && payload.runId) assistant?.abortRun(payload.runId);
                else if (payload.command === 'agent-deleted') onCredentialInvalid?.();
                else if (payload.command === 'agent-config-updated') {
                  if (presence?.syncProfile) presence.syncProfile();
                  else presence?.command();
                } else presence?.command();
              } else {
                presence?.command();
              }
            } catch {
              presence?.command();
            }
          }
        });
      } catch (err) {
        if (isCredentialInvalidError(err)) {
          onCredentialInvalid?.();
          break;
        }
        // Reconnect below.
      } finally {
        clearTimeout(staleTimer);
        presence?.connectionChanged(false);
      }
      if (!signal.aborted) {
        await delay(1_500, signal);
        if (!signal.aborted) void drain();
      }
    }
  } finally {
    clearInterval(fallback);
  }
}
