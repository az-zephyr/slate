import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentRedetectResult } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  parseRedetectEventLine,
  REDETECT_REPORT_PREFIX,
  resolveAgentMultiLauncher,
} from '../src/domain/agent-redetect.js';
import { createTestDatabase } from './test-database.js';

describe('agent redetect helpers', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'slate-redetect-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses valid structured report lines and ignores non-protocol or malformed lines', () => {
    expect(
      parseRedetectEventLine(`${REDETECT_REPORT_PREFIX}{"event":"detected","drivers":["codex","claude-code"]}`),
    ).toEqual({
      event: 'detected',
      drivers: ['codex', 'claude-code'],
    });
    expect(parseRedetectEventLine(`${REDETECT_REPORT_PREFIX}{"event":"started","driver":"antigravity"}`)).toEqual({
      event: 'started',
      driver: 'antigravity',
    });
    expect(parseRedetectEventLine(`${REDETECT_REPORT_PREFIX}{"event":"already_running","driver":"codex"}`)).toEqual({
      event: 'already_running',
      driver: 'codex',
    });
    expect(
      parseRedetectEventLine(`${REDETECT_REPORT_PREFIX}{"event":"failed","driver":"claude-code","message":"boom"}`),
    ).toEqual({
      event: 'failed',
      driver: 'claude-code',
      message: 'boom',
    });
    const agentId = '11111111-1111-4111-8111-111111111111';
    expect(
      parseRedetectEventLine(
        `${REDETECT_REPORT_PREFIX}${JSON.stringify({
          event: 'targets',
          targets: [{ key: `existing:${agentId}`, kind: 'existing', driver: 'antigravity', name: 'Amber', agentId }],
        })}`,
      ),
    ).toEqual({
      event: 'targets',
      targets: [{ key: `existing:${agentId}`, kind: 'existing', driver: 'antigravity', name: 'Amber', agentId }],
    });
    expect(
      parseRedetectEventLine(
        `${REDETECT_REPORT_PREFIX}${JSON.stringify({
          event: 'started',
          driver: 'antigravity',
          key: `existing:${agentId}`,
          kind: 'existing',
          name: 'Amber',
          agentId,
        })}`,
      ),
    ).toEqual({
      event: 'started',
      driver: 'antigravity',
      key: `existing:${agentId}`,
      kind: 'existing',
      name: 'Amber',
      agentId,
    });

    expect(parseRedetectEventLine('普通日志输出')).toBeNull();
    expect(parseRedetectEventLine(`${REDETECT_REPORT_PREFIX}{invalid`)).toBeNull();
    expect(parseRedetectEventLine(`${REDETECT_REPORT_PREFIX}{"event":"started","driver":"unknown"}`)).toBeNull();
  });

  it('resolves packaged, monorepo dev, and built agent launchers in priority order', () => {
    expect(resolveAgentMultiLauncher({ repoRoot: tempDir })).toBeNull();

    const builtMulti = path.join(tempDir, 'apps/agent/dist/multi.js');
    mkdirSync(path.dirname(builtMulti), { recursive: true });
    writeFileSync(builtMulti, '');
    expect(resolveAgentMultiLauncher({ repoRoot: tempDir })).toEqual({
      command: process.execPath,
      args: [builtMulti],
      cwd: tempDir,
    });

    const devMulti = path.join(tempDir, 'apps/agent/src/multi.ts');
    const tsxCli = path.join(tempDir, 'apps/agent/node_modules/tsx/dist/cli.mjs');
    mkdirSync(path.dirname(devMulti), { recursive: true });
    mkdirSync(path.dirname(tsxCli), { recursive: true });
    writeFileSync(devMulti, '');
    writeFileSync(tsxCli, '');
    expect(resolveAgentMultiLauncher({ repoRoot: tempDir })).toEqual({
      command: process.execPath,
      args: [tsxCli, devMulti],
      cwd: path.join(tempDir, 'apps/agent'),
    });

    const packagedMulti = path.join(tempDir, 'dist/agent/multi.js');
    mkdirSync(path.dirname(packagedMulti), { recursive: true });
    writeFileSync(packagedMulti, '');
    expect(resolveAgentMultiLauncher({ packageRoot: tempDir })).toEqual({
      command: process.execPath,
      args: [packagedMulti],
      cwd: tempDir,
    });
  });
});

describe('POST /v1/agents/redetect', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let calls: number;
  let nextResult: AgentRedetectResult;

  beforeEach(async () => {
    db = await createTestDatabase('agent-redetect');
    calls = 0;
    nextResult = {
      detected: ['codex', 'claude-code'],
      started: ['claude-code'],
      alreadyRunning: ['codex'],
      pending: [],
      failed: [],
    };
    app = await createApp({
      pool: db.pool,
      redetectAgents: async () => {
        calls += 1;
        return nextResult;
      },
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
  });

  it('allows human to trigger agent redetect and blocks agent tokens', async () => {
    const okRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/redetect',
      payload: {},
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual(nextResult);
    expect(calls).toBe(1);

    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const agentRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/redetect',
      headers: { authorization: `Bearer ${reg.token}` },
      payload: {},
    });
    expect(agentRes.statusCode).toBe(403);
    expect(calls).toBe(1);
  });
});
