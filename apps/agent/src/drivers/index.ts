import type { DriverType } from '@slate/contracts';
import { createAntigravityDriver } from './antigravity.js';
import { createClaudeCodeDriver } from './claude-code.js';
import { createCodexDriver } from './codex.js';
import type { CliDriver } from './types.js';

export type { AuthCheckResult, CliDriver, DriverRunOptions, DriverRunResult } from './types.js';

export function createDriver(type: DriverType): CliDriver {
  if (type === 'codex') return createCodexDriver();
  if (type === 'claude-code') return createClaudeCodeDriver();
  return createAntigravityDriver();
}

export function detectInstalledDrivers(): DriverType[] {
  const all: DriverType[] = ['codex', 'claude-code', 'antigravity'];
  return all.filter(type => createDriver(type).binaryPath() !== null);
}
