import { type DriverType, driverTypeSchema } from '@slate/contracts';
import { createAntigravityDriver } from './antigravity.js';
import { createClaudeCodeDriver } from './claude-code.js';
import { createCodexDriver } from './codex.js';
import { createPiAgentDriver } from './pi-agent.js';
import type { CliDriver } from './types.js';

export type { AuthCheckResult, CliDriver, DriverRunOptions, DriverRunResult } from './types.js';

export interface DriverSpec {
  readonly create: () => CliDriver;
  readonly cliCommand: string;
  readonly skillDir: string;
  readonly guideFile: string;
}

export const DRIVER_SPECS: Record<DriverType, DriverSpec> = {
  codex: {
    create: createCodexDriver,
    cliCommand: 'codex',
    skillDir: '.agents/skills/slate-card',
    guideFile: 'AGENTS.md',
  },
  'claude-code': {
    create: createClaudeCodeDriver,
    cliCommand: 'claude',
    skillDir: '.claude/skills/slate-card',
    guideFile: 'CLAUDE.md',
  },
  antigravity: {
    create: createAntigravityDriver,
    cliCommand: 'agy',
    skillDir: '.agents/skills/slate-card',
    guideFile: 'AGENTS.md',
  },
  'pi-agent': {
    create: createPiAgentDriver,
    cliCommand: 'pi',
    skillDir: '.pi/skills/slate-card',
    guideFile: 'AGENTS.md',
  },
};

export function createDriver(type: DriverType): CliDriver {
  return DRIVER_SPECS[type].create();
}

export function detectInstalledDrivers(): DriverType[] {
  return driverTypeSchema.options.filter(type => createDriver(type).binaryPath() !== null);
}
