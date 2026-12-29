import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendCommentSnippet,
  formatGitFileMentionSnippet,
  parseUnifiedDiff,
  splitGitFilePath,
  summarizeGitLineStats,
} from '../src/card-drawer/git-diff-utils.ts';

test('parseUnifiedDiff strips git headers and computes old/new line numbers', () => {
  const sample = [
    'diff --git a/src/demo.ts b/src/demo.ts',
    'index 1111111..2222222 100644',
    '--- a/src/demo.ts',
    '+++ b/src/demo.ts',
    '@@ -10,4 +10,5 @@ export function demo() {',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+const c = 4;',
    ' return a + b;',
    '\\ No newline at end of file',
    '',
  ].join('\n');

  const lines = parseUnifiedDiff(sample).map(({ kind, oldLine, newLine, text }) => ({ kind, oldLine, newLine, text }));
  assert.deepEqual(lines, [
    { kind: 'hunk', oldLine: null, newLine: null, text: '@@ -10,4 +10,5 @@ export function demo() {' },
    { kind: 'context', oldLine: 10, newLine: 10, text: 'const a = 1;' },
    { kind: 'del', oldLine: 11, newLine: null, text: 'const b = 2;' },
    { kind: 'add', oldLine: null, newLine: 11, text: 'const b = 3;' },
    { kind: 'add', oldLine: null, newLine: 12, text: 'const c = 4;' },
    { kind: 'context', oldLine: 12, newLine: 13, text: 'return a + b;' },
    { kind: 'meta', oldLine: null, newLine: null, text: '\\ No newline at end of file' },
  ]);
});

test('splitGitFilePath, mention snippet, and line stats helpers work cleanly', () => {
  assert.deepEqual(splitGitFilePath('README.md'), { dir: '', name: 'README.md' });
  assert.deepEqual(splitGitFilePath('apps/api/src/git.ts'), { dir: 'apps/api/src', name: 'git.ts' });
  assert.equal(formatGitFileMentionSnippet('apps/web/src/App.tsx'), '`apps/web/src/App.tsx`');
  assert.equal(appendCommentSnippet('', '`src/a.ts`'), '`src/a.ts` ');
  assert.equal(appendCommentSnippet('请看一下', '`src/a.ts`'), '请看一下 `src/a.ts` ');
  assert.deepEqual(
    summarizeGitLineStats([
      { additions: 10, deletions: 2 },
      { additions: null, deletions: null },
      { additions: 5, deletions: 4 },
    ]),
    { additions: 15, deletions: 6 },
  );
});
