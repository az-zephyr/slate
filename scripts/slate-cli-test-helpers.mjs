import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function createBufferWriter() {
  let text = '';
  return {
    write(chunk) {
      text += String(chunk);
    },
    output() {
      return text;
    },
  };
}

export async function setupRuntimeFixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'slate-cli-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const credFile = path.join(dir, 'cred.json');
  const configFile = path.join(dir, 'runtime.json');
  const cred = {
    apiBase: options.apiBase ?? 'http://127.0.0.1:4310/v1',
    token: options.token ?? 'sl_secret_token_abc123',
  };
  const runtime = {
    credentialFile: options.credentialFile ?? credFile,
    cardId: options.cardId ?? 'card-1',
    projectId: options.projectId ?? 'proj-1',
    ...(options.runtimeExtra ?? {}),
  };

  await writeFile(credFile, JSON.stringify(cred), { mode: 0o600 });
  await chmod(credFile, options.credMode ?? 0o600);
  await writeFile(configFile, JSON.stringify(runtime), { mode: 0o600 });
  await chmod(configFile, options.configMode ?? 0o600);

  return { dir, credFile, configFile, cred, runtime };
}
