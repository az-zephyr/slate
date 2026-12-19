import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardEvent } from '@slate/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverValidCredentials } from '../src/local.js';
import { isTargetedToAgent } from '../src/loop.js';
import { buildPrompt } from '../src/prompt.js';
import { makeTestCard } from './loop-fixtures.js';

const AGENT_A = '11111111-1111-4111-8111-111111111111';
const AGENT_B = '22222222-2222-4222-8222-222222222222';
const AGENT_STALE = '33333333-3333-4333-8333-333333333333';

describe('Multi-instance credentials, routing and prompt', () => {
  let localDir: string;

  beforeEach(() => {
    localDir = mkdtempSync(path.join(tmpdir(), 'slate-agent-mi-'));
  });

  afterEach(() => {
    rmSync(localDir, { recursive: true, force: true });
  });

  it('discovers multiple valid credentials of the same driver, syncs names and cleans up 401 stale files', async () => {
    const apiBase = 'http://127.0.0.1:3100/v1';
    const writeCred = (id: string, name: string, token: string) =>
      writeFileSync(
        path.join(localDir, `agent-codex-${id}.json`),
        JSON.stringify({ apiBase, token, agentId: id, name, driver: 'codex', projectId: null }),
      );

    writeCred(AGENT_A, 'Codex', 'token_valid_aaaaaaaaaaaaaaaaaaaa');
    writeCred(AGENT_B, 'Codex #2', 'token_valid_bbbbbbbbbbbbbbbbbbbb');
    writeCred(AGENT_STALE, 'Codex Old', 'token_stale_cccccccccccccccccccc');
    writeFileSync(path.join(localDir, `agent-cursor-${AGENT_STALE}.json`), '{}');
    writeFileSync(path.join(localDir, `agent-sessions-${AGENT_STALE}.json`), '{}');

    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      if (auth.includes('token_valid_aaa')) {
        return new Response(JSON.stringify({ id: AGENT_A, name: 'Codex-Renamed', driver: 'codex', projectId: null }), {
          status: 200,
        });
      }
      if (auth.includes('token_valid_bbb')) {
        return new Response(JSON.stringify({ id: AGENT_B, name: 'Codex #2', driver: 'codex', projectId: null }), {
          status: 200,
        });
      }
      return new Response('Unauthorized', { status: 401 });
    }) as typeof fetch;

    const result = await discoverValidCredentials({ apiBase, localDir, drivers: ['codex'], fetcher });
    expect(result.valid.map(v => v.credential.agentId)).toEqual([AGENT_A, AGENT_B]);
    expect(result.valid[0]!.credential.name).toBe('Codex-Renamed');
    expect(result.removed).toHaveLength(1);

    // Synced name persisted to disk
    const persisted = JSON.parse(readFileSync(path.join(localDir, `agent-codex-${AGENT_A}.json`), 'utf8'));
    expect(persisted.name).toBe('Codex-Renamed');

    // Stale files cleaned up
    expect(existsSync(path.join(localDir, `agent-codex-${AGENT_STALE}.json`))).toBe(false);
    expect(existsSync(path.join(localDir, `agent-cursor-${AGENT_STALE}.json`))).toBe(false);
    expect(existsSync(path.join(localDir, `agent-sessions-${AGENT_STALE}.json`))).toBe(false);
  });

  it('isTargetedToAgent allows peer-agent targeted events while excluding self', () => {
    const baseEvent: CardEvent = {
      id: 'ev-1',
      serverSeq: '10',
      projectId: 'proj-1',
      cardId: 'card-1',
      type: 'comment',
      actorKind: 'agent',
      actorId: AGENT_A,
      actorName: 'Codex #1',
      data: { text: 'Please review', targetActorIds: [AGENT_B] },
      createdAt: new Date().toISOString(),
    };

    expect(isTargetedToAgent(baseEvent, AGENT_B)).toBe(true);
    expect(isTargetedToAgent(baseEvent, AGENT_A)).toBe(false);
    expect(isTargetedToAgent({ ...baseEvent, data: { text: 'Self', targetActorIds: [AGENT_A] } }, AGENT_A)).toBe(false);
  });

  it('buildPrompt objectively formats peer-agent triggers and exposes collaborator agentIds', () => {
    const triggerEvent: CardEvent = {
      id: 'ev-2',
      serverSeq: '12',
      projectId: 'proj-1',
      cardId: 'card-1',
      type: 'comment',
      actorKind: 'agent',
      actorId: AGENT_A,
      actorName: 'Codex #1',
      data: { text: '请帮我复核当前分支', targetActorIds: [AGENT_B] },
      createdAt: new Date().toISOString(),
    };
    const card = makeTestCard({
      defaultAgentId: AGENT_A,
      title: '多实例协作测试',
      body: '测试正文',
      participants: [
        {
          agentId: AGENT_A,
          agentName: 'Codex #1',
          driver: 'codex',
          processing: false,
          activityText: '',
          workDir: null,
          branch: null,
          lastOutcome: null,
          lastOutcomeEventId: null,
          lastOutcomeSummary: null,
          updatedAt: new Date().toISOString(),
        },
        {
          agentId: AGENT_B,
          agentName: 'Codex #2',
          driver: 'codex',
          processing: true,
          activityText: '',
          workDir: null,
          branch: null,
          lastOutcome: null,
          lastOutcomeEventId: null,
          lastOutcomeSummary: null,
          updatedAt: new Date().toISOString(),
        },
      ],
      events: [triggerEvent],
    });

    const prompt = buildPrompt({
      agentId: AGENT_B,
      agentName: 'Codex #2',
      driver: 'codex',
      card,
      event: triggerEvent,
      workspace: {
        workDir: localDir,
        branch: null,
        binDir: localDir,
        skillPath: path.join(localDir, 'SKILL.md'),
        runtimeConfigFile: path.join(localDir, 'rt.json'),
      },
    });

    expect(prompt).toContain(`协作者 Codex #1（agentId=${AGENT_A}）提及了你：`);
    expect(prompt).toContain(`agentId=${AGENT_A}`);
    expect(prompt).toContain(`协作者：Codex #2（codex，agentId=${AGENT_B}）`);
  });
});
