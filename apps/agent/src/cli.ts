import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { type DriverType, driverTypeSchema } from '@slate/contracts';
import { BoardApi } from './api.js';
import { AssistantRunner } from './assistant.js';
import { createDriver } from './drivers/index.js';
import { atomicJson, cleanupStaleAgentFiles, ensureCredential, local, processLock } from './local.js';
import { AgentLoop, parseMaxConcurrency } from './loop.js';
import { AgentPresenceReporter } from './presence.js';
import { watchEvents } from './watch.js';

export async function runAgentProcess(options: {
  driver: DriverType;
  name?: string;
  apiBase?: string;
  credentialFile?: string;
  projectId?: string | null;
  cardId?: string;
  maxConcurrency?: number;
  signal?: AbortSignal;
  onReady?: (info: { agentId: string; name: string; driver: DriverType }) => void;
}) {
  const maxConcurrency = parseMaxConcurrency(options.maxConcurrency ?? process.env.SLATE_AGENT_CONCURRENCY);
  await mkdir(local, { recursive: true, mode: 0o700 });
  const { file, credential } = await ensureCredential({
    driver: options.driver,
    name: options.name,
    apiBase: options.apiBase,
    explicitFile: options.credentialFile,
    projectId: options.projectId,
  });

  const release = await processLock(credential.agentId);
  const recordsDir = path.join(local, 'agent-runs');
  await mkdir(recordsDir, { recursive: true, mode: 0o700 });

  const driver = createDriver(credential.driver);
  const api = new BoardApi(credential);
  let presence: AgentPresenceReporter | undefined;
  const loop = new AgentLoop(api, driver, {
    agentId: credential.agentId,
    agentName: credential.name,
    credentialFile: file,
    cursorFile: path.join(local, `agent-cursor-${credential.agentId}.json`),
    sessionsFile: path.join(local, `agent-sessions-${credential.agentId}.json`),
    recordsDir,
    cardId: options.cardId,
    maxConcurrency,
    onAuthChanged: () => {
      void presence?.report({ forceAuthCheck: true });
    },
    log: console.log,
  });

  let currentName = credential.name;
  const internalStop = new AbortController();
  const stopSignal = options.signal ? AbortSignal.any([options.signal, internalStop.signal]) : internalStop.signal;
  let credentialInvalidated = false;
  const handleCredentialInvalid = () => {
    if (credentialInvalidated || stopSignal.aborted) return;
    credentialInvalidated = true;
    console.log(`[${currentName}] 凭据已失效或 Agent 已被移除，停止接入进程`);
    internalStop.abort();
  };
  const handleNameChanged = (nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === currentName) return;
    currentName = trimmed;
    loop.setAgentName(trimmed);
    assistant.setAgentName(trimmed);
    void atomicJson(file, { ...credential, name: trimmed }).catch(() => {});
  };

  presence = new AgentPresenceReporter(
    api,
    driver,
    loop,
    msg => console.log(`[${currentName}] ${msg}`),
    handleCredentialInvalid,
    handleNameChanged,
  );
  const assistant = new AssistantRunner(api, driver, {
    agentId: credential.agentId,
    agentName: credential.name,
    credentialFile: file,
    recordsDir,
    onAuthChanged: () => {
      void presence?.report({ forceAuthCheck: true });
    },
    onCredentialInvalid: handleCredentialInvalid,
    log: console.log,
  });

  const onExitSignal = () => internalStop.abort();
  if (!options.signal) {
    process.on('SIGINT', onExitSignal);
    process.on('SIGTERM', onExitSignal);
  }

  try {
    await loop.init();
    await presence.start();
    if (stopSignal.aborted) return;
    options.onReady?.({ agentId: credential.agentId, name: currentName, driver: credential.driver });
    const bin = driver.binaryPath() ?? '未找到可执行文件';
    const scopeSuffix = credential.projectId ? ` · 项目=${credential.projectId}` : '';
    console.log(
      `[${currentName}] 已接入看板 (${credential.driver})${scopeSuffix} · 并发=${maxConcurrency} · CLI=${bin} · 凭据=${path.basename(file)}`,
    );
    await watchEvents(
      loop,
      api.eventStream.bind(api),
      stopSignal,
      msg => console.log(`[${currentName}] ${msg}`),
      presence,
      assistant,
      handleCredentialInvalid,
    );
  } finally {
    if (!options.signal) {
      process.off('SIGINT', onExitSignal);
      process.off('SIGTERM', onExitSignal);
    }
    await assistant.stop().catch(() => {});
    await presence.stop().catch(() => {});
    await loop.stop().catch(() => {});
    if (credentialInvalidated) {
      await cleanupStaleAgentFiles(credential.agentId, local).catch(() => {});
    }
    await release();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href &&
  path.basename(process.argv[1]).startsWith('cli.')
) {
  const rawArgs = process.argv.slice(2);
  const cleanArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const { values } = parseArgs({
    args: cleanArgs,
    options: {
      driver: { type: 'string', default: 'codex' },
      name: { type: 'string' },
      api: { type: 'string' },
      credential: { type: 'string' },
      project: { type: 'string' },
      card: { type: 'string' },
      concurrency: { type: 'string' },
    },
    strict: true,
  });

  try {
    await runAgentProcess({
      driver: driverTypeSchema.parse(values.driver),
      name: values.name,
      apiBase: values.api,
      credentialFile: values.credential,
      projectId: values.project,
      cardId: values.card,
      maxConcurrency: parseMaxConcurrency(values.concurrency ?? process.env.SLATE_AGENT_CONCURRENCY),
    });
  } catch (err) {
    console.error(`Agent 启动失败：${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
