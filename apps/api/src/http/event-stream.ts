import type { ServerResponse } from 'node:http';
import type { BoardNotification, PublishNotification } from '../domain/notifications.js';

const heartbeatMs = 15_000;

interface StreamScope {
  projectId?: string;
  agentId?: string;
}

export class BoardEventStreams {
  private stopped = false;
  private streams = new Map<ServerResponse, StreamScope>();
  private heartbeat = setInterval(() => {
    for (const response of this.streams.keys()) this.write(response, 'heartbeat', {});
  }, heartbeatMs);

  publish: PublishNotification = (notification: BoardNotification) => {
    for (const [response, scope] of this.streams) {
      if (notification.type === 'wake') {
        if (scope.projectId && scope.projectId !== notification.projectId) continue;
        this.write(response, 'wake', notification);
      } else if (notification.type === 'board_updated') {
        if (scope.projectId && notification.projectId && scope.projectId !== notification.projectId) continue;
        this.write(response, 'board_updated', notification);
      } else if (notification.type === 'assistant_delta') {
        if (scope.agentId) continue;
        if (scope.projectId && scope.projectId !== notification.projectId) continue;
        this.write(response, 'assistant_delta', notification);
      } else if (notification.type === 'card_run_step') {
        if (scope.agentId) continue;
        if (scope.projectId && scope.projectId !== notification.projectId) continue;
        this.write(response, 'card_run_step', notification);
      } else if (notification.type === 'command') {
        if (scope.agentId && scope.agentId !== notification.agentId) continue;
        this.write(response, 'command', notification);
      }
    }
  };

  subscribe(response: ServerResponse, scope: StreamScope = {}) {
    if (this.stopped) return false;
    this.streams.set(response, scope);
    response.on('close', () => this.streams.delete(response));
    response.on('error', () => this.disconnect(response));
    this.write(response, 'ready', {});
    return true;
  }

  private disconnect(response: ServerResponse) {
    this.streams.delete(response);
    response.destroy();
  }

  private write(response: ServerResponse, event: string, data: object) {
    try {
      if (!response.destroyed && response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) return;
    } catch {
      /* disconnect dead stream */
    }
    this.disconnect(response);
  }

  close() {
    this.stopped = true;
    clearInterval(this.heartbeat);
    for (const response of this.streams.keys()) response.end();
    this.streams.clear();
  }
}
