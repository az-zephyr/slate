import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: ['@slate/contracts'],
  async onSuccess() {
    // tsup strips the required "node:" prefix from Node 22's node:sqlite built-in.
    const serverPath = join('dist', 'server.js');
    const code = readFileSync(serverPath, 'utf8').replaceAll('from "sqlite"', 'from "node:sqlite"');
    writeFileSync(serverPath, code);
    for (const file of readdirSync('src/db')) {
      if (file.endsWith('.sql')) {
        cpSync(join('src/db', file), join('dist', file));
      }
    }
  },
});
