import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardEvent, CardParticipant } from '@slate/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverValidCredentials } from '../src/local.js';
import { isTargetedToAgent } from '../src/loop.js';
import { planMultiLaunchTargets } from '../src/multi.js';
import { buildPrompt } from '../src/prompt.js';
import { makeTestCard } from './loop-fixtures.js';

const AGENT_A = '11111111-1111-4111-8111-111111111111';
const AGENT_B = '22222222-2222-4222-8222-222222222222';
const AGENT_STALE = '33333333-3333-4333-8333-333333333333';

const makeParticipant = (agentId: string, agentName: string, processing = false): CardParticipant => ({
  agentId,
  agentName,
  driver: 'codex',
  processing,
  activityText: '',
  workDir: null,
  branch: null,
  lastOutcome: null,
  lastOutcomeEventId: null,
  lastOutcomeSummary: null,
  updatedAt: new Date().toISOString(),
});

describe('Multi-instance credentials, routing and prompt', () => {
  let localDir: string;

  beforeEach(() => {
    localDir = mkdtempSync(path.join(tmpdir(), 'slate-agent-mi-'));
  });

  afterEach(() => {
    rmSync(localDir, { recursive: true, force: true });
  });

  it('discovers valid same-driver credentials and cleans up 401 stale files', async () => {
    const apiBase = 'http://127.0.0.1:3100/v1';
    for (const [id, name, token] of [
      [AGENT_A, 'Codex', 'token_valid_aaaaaaaaaaaaaaaaaaaa'],
      [AGENT_B, 'Codex #2', 'token_valid_bbbbbbbbbbbbbbbbbbbb'],
      [AGENT_STALE, 'Codex Old', 'token_stale_cccccccccccccccccccc'],
    ] as const) {
      writeFileSync(
        path.join(localDir, `agent-codex-${id}.json`),
        JSON.stringify({ apiBase, token, agentId: id, name, driver: 'codex', projectId: null }),
      );
    }
    writeFileSync(path.join(localDir, `agent-cursor-${AGENT_STALE}.json`), '{}');
    writeFileSync(path.join(localDir, `agent-sessions-${AGENT_STALE}.json`), '{}');

    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      if (auth.includes('token_valid_aaa'))
        return new Response(JSON.stringify({ id: AGENT_A, name: 'Codex', driver: 'codex', projectId: null }));
      if (auth.includes('token_valid_bbb'))
        return new Response(JSON.stringify({ id: AGENT_B, name: 'Codex #2', driver: 'codex', projectId: null }));
      return new Response('Unauthorized', { status: 401 });
    }) as typeof fetch;

    const result = await discoverValidCredentials({ apiBase, localDir, drivers: ['codex'], fetcher });
    expect(result.valid.map(v => v.credential.agentId)).toEqual([AGENT_A, AGENT_B]);
    expect(result.removed).toHaveLength(1);
    expect(existsSync(path.join(localDir, `agent-codex-${AGENT_STALE}.json`))).toBe(false);
    expect(existsSync(path.join(localDir, `agent-cursor-${AGENT_STALE}.json`))).toBe(false);
    expect(existsSync(path.join(localDir, `agent-sessions-${AGENT_STALE}.json`))).toBe(false);
  });

  it('allows peer-agent targeting while excluding self and renders agentIds in prompt', () => {
    const event: CardEvent = {
      id: 'ev-1',
      serverSeq: '10',
      projectId: 'proj-1',
      cardId: 'card-1',
      type: 'comment',
      actorKind: 'agent',
      actorId: AGENT_A,
      actorName: 'Codex #1',
      data: { text: '请复核当前分支', targetActorIds: [AGENT_B] },
      createdAt: new Date().toISOString(),
    };

    expect(isTargetedToAgent(event, AGENT_B)).toBe(true);
    expect(isTargetedToAgent(event, AGENT_A)).toBe(false);
    expect(isTargetedToAgent({ ...event, data: { text: 'Self', targetActorIds: [AGENT_A] } }, AGENT_A)).toBe(false);

    const card = makeTestCard({
      defaultAgentId: AGENT_A,
      participants: [makeParticipant(AGENT_A, 'Codex #1'), makeParticipant(AGENT_B, 'Codex #2', true)],
      events: [event],
    });
    const prompt = buildPrompt({
      agentId: AGENT_B,
      agentName: 'Codex #2',
      driver: 'codex',
      card,
      event,
      workspace: {
        workDir: localDir,
        branch: null,
        binDir: localDir,
        skillPath: path.join(localDir, 'SKILL.md'),
        runtimeConfigFile: path.join(localDir, 'rt.json'),
      },
    });
    expect(prompt).toContain(`协作者 Codex #1（agentId=${AGENT_A}）提及了你：`);
    expect(prompt).toContain(`协作者：Codex #2（codex，agentId=${AGENT_B}）`);
  });

  it('planMultiLaunchTargets only auto-registers on first bootstrap and otherwise reconnects existing instances', () => {
    const bootstrap = planMultiLaunchTargets({
      requestedDrivers: ['codex', 'antigravity'],
      allValidCredentials: [],
    });
    expect(bootstrap).toEqual([
      { kind: 'register', key: 'register:codex', driver: 'codex', label: 'Codex' },
      { kind: 'register', key: 'register:antigravity', driver: 'antigravity', label: 'Antigravity' },
    ]);

    const existing = [
      {
        file: '/tmp/a.json',
        credential: {
          apiBase: 'http://127.0.0.1:3100/v1',
          token: 'token_aaaa_1234567890',
          agentId: AGENT_A,
          name: 'Amber',
          driver: 'antigravity' as const,
          projectId: null,
        },
      },
      {
        file: '/tmp/b.json',
        credential: {
          apiBase: 'http://127.0.0.1:3100/v1',
          token: 'token_bbbb_1234567890',
          agentId: AGENT_B,
          name: 'Cloud',
          driver: 'antigravity' as const,
          projectId: null,
        },
      },
    ];

    const reconnect = planMultiLaunchTargets({
      requestedDrivers: ['codex', 'claude-code', 'antigravity'],
      allValidCredentials: existing,
    });
    expect(reconnect).toEqual([
      {
        kind: 'existing',
        key: `existing:${AGENT_A}`,
        agentId: AGENT_A,
        driver: 'antigravity',
        file: '/tmp/a.json',
        label: 'Amber',
      },
      {
        kind: 'existing',
        key: `existing:${AGENT_B}`,
        agentId: AGENT_B,
        driver: 'antigravity',
        file: '/tmp/b.json',
        label: 'Cloud',
      },
    ]);

    const filteredOut = planMultiLaunchTargets({
      requestedDrivers: ['codex'],
      allValidCredentials: existing,
    });
    expect(filteredOut).toEqual([]);
  });
});
