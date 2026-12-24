import type { AssistantRunKind, CardEventType, CardRunStepStreamEvent } from '@slate/contracts';
import type { Client } from '../db/pool.js';

export type BoardNotification =
  | {
      type: 'wake';
      projectId: string;
      cardId: string;
      eventId: string;
      serverSeq: string;
      eventType: CardEventType;
      targetActorIds: string[];
    }
  | {
      type: 'board_updated';
      projectId?: string;
      cardId?: string;
      reason: string;
    }
  | {
      type: 'assistant_delta';
      projectId: string;
      runId: string;
      threadId: string;
      kind: AssistantRunKind;
      text: string;
      stage: 'streaming' | 'structuring';
      activityText?: string;
    }
  | CardRunStepStreamEvent
  | {
      type: 'command';
      command:
        | 'login-requested'
        | 'stop-agent'
        | 'assistant-run'
        | 'stop-assistant-run'
        | 'agent-deleted'
        | 'agent-config-updated';
      agentId: string;
      requestId?: string;
      cardId?: string;
      runId?: string;
    };

export type PublishNotification = (notification: BoardNotification) => void;

export function notifyAfterCommit(
  client: Client,
  publish: PublishNotification | undefined,
  notification: BoardNotification,
) {
  if (publish) client.afterCommit(() => publish(notification));
}
