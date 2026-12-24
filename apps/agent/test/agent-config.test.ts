import type { AgentPresenceAck } from '@slate/contracts';
import { describe, expect, it, vi } from 'vitest';
import { agyArgs, parseAgyModelsOutput } from '../src/drivers/antigravity.js';
import { claudeArgs, parseClaudeHelpModelAliases } from '../src/drivers/claude-code.js';
import { codexArgs, parseCodexModelsCache } from '../src/drivers/codex.js';
import { parsePiModelOptions, piArgs } from '../src/drivers/pi-agent.js';
import type { CliDriver } from '../src/drivers/types.js';
import { AgentPresenceReporter } from '../src/presence.js';

describe('Agent instance config, model parsing & profile hot-sync', () => {
  it('applies per-instance config with higher priority than env vars across all 4 drivers', () => {
    const saved = {
      CODEX_MODEL: process.env.CODEX_MODEL,
      CODEX_REASONING_EFFORT: process.env.CODEX_REASONING_EFFORT,
      CLAUDE_MODEL: process.env.CLAUDE_MODEL,
      CLAUDE_EFFORT: process.env.CLAUDE_EFFORT,
      AGY_MODEL: process.env.AGY_MODEL,
      AGY_EFFORT: process.env.AGY_EFFORT,
      PI_MODEL: process.env.PI_MODEL,
      PI_PROVIDER: process.env.PI_PROVIDER,
      PI_THINKING: process.env.PI_THINKING,
    };
    process.env.CODEX_MODEL = 'env-codex';
    process.env.CODEX_REASONING_EFFORT = 'low';
    process.env.CLAUDE_MODEL = 'env-claude';
    process.env.CLAUDE_EFFORT = 'low';
    process.env.AGY_MODEL = 'env-agy';
    process.env.AGY_EFFORT = 'low';
    process.env.PI_MODEL = 'env-pi';
    process.env.PI_PROVIDER = 'env-provider';
    process.env.PI_THINKING = 'low';

    try {
      expect(codexArgs('/tmp/w', undefined, { config: { model: 'o3', effort: 'xhigh' } })).toEqual(
        expect.arrayContaining(['-m', 'o3', '-c', 'model_reasoning_effort="xhigh"']),
      );

      expect(claudeArgs(undefined, { config: { model: 'opus', effort: 'max' } })).toEqual(
        expect.arrayContaining(['--model', 'opus', '--effort', 'max']),
      );

      expect(agyArgs('hi', undefined, { config: { model: 'gemini-4-neon-high', effort: 'high' } })).toEqual(
        expect.arrayContaining(['--model', 'gemini-4-neon-high', '--effort', 'high']),
      );

      expect(piArgs(undefined, { config: { provider: 'openai-codex', model: 'gpt-6-sol', effort: 'high' } })).toEqual(
        expect.arrayContaining(['--provider', 'openai-codex', '--model', 'gpt-6-sol', '--thinking', 'high']),
      );
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('parses Antigravity and Pi CLI model outputs cleanly', () => {
    const agyRaw = [
      'Fetching available models...',
      'gemini-4-neon-high\tGemini Neon (High)',
      'gemini-4-neon-high\tGemini Neon (High)',
      'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
      '',
    ].join('\n');
    expect(parseAgyModelsOutput(agyRaw)).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
      { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
    ]);

    const piRaw = [
      'warning: cache refresh',
      'provider      model          context  max-out  thinking  images',
      'openai-codex  gpt-6-sol      500K     128K     yes       yes',
      'openai-codex  gpt-6-sol      500K     128K     yes       yes',
      'anthropic     claude-opus    200K     64K      yes       yes',
    ].join('\n');
    expect(parsePiModelOptions(piRaw)).toEqual([
      { id: 'gpt-6-sol', provider: 'openai-codex', label: 'openai-codex/gpt-6-sol' },
      { id: 'claude-opus', provider: 'anthropic', label: 'anthropic/claude-opus' },
    ]);

    const codexCache = JSON.stringify({
      models: [
        { slug: 'gpt-6-sol', display_name: 'GPT-6-Sol', visibility: 'list', priority: 2 },
        { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', priority: 0 },
        { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', priority: 1 },
      ],
    });
    expect(parseCodexModelsCache(codexCache)).toEqual([
      { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
      { id: 'gpt-6-sol', label: 'GPT-6-Sol' },
    ]);

    const claudeHelp = `  --model <model>  Provide an alias (e.g. 'opus', 'sonnet') or full name ('claude-sonnet-4-6').`;
    expect(parseClaudeHelpModelAliases(claudeHelp)).toEqual([
      { id: 'opus', label: 'Opus' },
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6' },
      { id: 'haiku', label: 'Haiku' },
    ]);
  });

  it('hot-syncs agentName and agentConfig from presence ack', async () => {
    const synced: Array<{ name?: string; config?: unknown }> = [];
    const api = {
      presence: vi.fn(
        async (): Promise<AgentPresenceAck> => ({
          ok: true,
          agentName: 'Renamed Agent',
          agentConfig: { model: 'gpt-5.4', effort: 'high' },
          pendingLoginRequest: null,
        }),
      ),
      loginProgress: vi.fn(),
    };
    const driver: CliDriver = {
      type: 'codex',
      authMode: 'device_flow',
      binaryPath: () => '/usr/local/bin/codex',
      checkAuth: vi.fn(async () => ({ loginState: 'logged_in' as const })),
      run: vi.fn(),
    };
    const reporter = new AgentPresenceReporter(
      api,
      driver,
      { state: { cursor: '0' }, busy: false, loginBlocked: false },
      () => {},
      undefined,
      profile => synced.push(profile),
    );
    await reporter.report();
    await reporter.stop();
    expect(synced).toEqual([{ name: 'Renamed Agent', config: { model: 'gpt-5.4', effort: 'high' } }]);
  });
});
