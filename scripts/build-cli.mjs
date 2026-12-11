import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = path.join(root, 'cli');
const tsupBin = path.join(root, 'apps/api/node_modules/.bin/tsup');

// 1. Bundle apps/agent into standalone ESM JS using tsup
const bundleAgent = spawnSync(tsupBin, ['--config', 'tsup.config.json'], {
  cwd: path.join(root, 'apps/agent'),
  stdio: 'inherit',
});
if ((bundleAgent.status ?? 1) !== 0) {
  process.exit(bundleAgent.status ?? 1);
}

// 2. Clean and assemble cli/ runtime artifacts
for (const dir of ['dist', 'scripts', 'skills']) {
  rmSync(path.join(cliDir, dir), { recursive: true, force: true });
}
mkdirSync(path.join(cliDir, 'dist/api'), { recursive: true });
mkdirSync(path.join(cliDir, 'dist/agent'), { recursive: true });
mkdirSync(path.join(cliDir, 'dist/web'), { recursive: true });
mkdirSync(path.join(cliDir, 'scripts'), { recursive: true });
mkdirSync(path.join(cliDir, 'skills/slate-card'), { recursive: true });

cpSync(path.join(root, 'apps/api/dist'), path.join(cliDir, 'dist/api'), { recursive: true });
cpSync(path.join(root, 'apps/agent/dist'), path.join(cliDir, 'dist/agent'), { recursive: true });
cpSync(path.join(root, 'apps/web/dist'), path.join(cliDir, 'dist/web'), { recursive: true });
cpSync(path.join(root, 'scripts/slate-cli.mjs'), path.join(cliDir, 'scripts/slate-cli.mjs'));
cpSync(path.join(root, 'scripts/slate-cli-help.mjs'), path.join(cliDir, 'scripts/slate-cli-help.mjs'));
cpSync(path.join(root, 'scripts/slate-cli-compact.mjs'), path.join(cliDir, 'scripts/slate-cli-compact.mjs'));
cpSync(path.join(root, 'scripts/git-worktree.mjs'), path.join(cliDir, 'scripts/git-worktree.mjs'));
cpSync(path.join(root, 'skills/slate-card/SKILL.md'), path.join(cliDir, 'skills/slate-card/SKILL.md'));
cpSync(path.join(root, 'README.md'), path.join(cliDir, 'README.md'));
cpSync(path.join(root, 'README.en.md'), path.join(cliDir, 'README.en.md'));
cpSync(path.join(root, 'LICENSE'), path.join(cliDir, 'LICENSE'));

chmodSync(path.join(cliDir, 'bin/slate.mjs'), 0o755);
console.log('CLI package assembled in cli/');
