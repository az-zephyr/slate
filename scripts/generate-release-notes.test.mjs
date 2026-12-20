import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildReleaseNotes } from './generate-release-notes.mjs';

describe('buildReleaseNotes', () => {
  it('prefers custom release notes and appends full changelog compare link', () => {
    const notes = buildReleaseNotes({
      tag: 'v0.4.0',
      prevTag: 'v0.3.3',
      repoUrl: 'https://github.com/az-zephyr/slate',
      customNotes: '### Highlights\n\n- Swarm it!\n',
      rawLog: 'abc1234\x1ffeat(web): ignored when custom notes exist',
    });

    assert.equal(
      notes,
      '### Highlights\n\n- Swarm it!\n\n**Full Changelog**: https://github.com/az-zephyr/slate/compare/v0.3.3...v0.4.0',
    );
  });

  it('does not duplicate full changelog link when custom notes already contain one', () => {
    const customNotes = '### Highlights\n\n**Full Changelog**: https://example.com/compare/v0.3.3...v0.4.0';
    const notes = buildReleaseNotes({
      tag: 'v0.4.0',
      prevTag: 'v0.3.3',
      repoUrl: 'https://github.com/az-zephyr/slate',
      customNotes,
    });

    assert.equal(notes, customNotes);
  });

  it('falls back to grouped commit notes when custom notes are empty', () => {
    const rawLog = [
      '1111111aaaa\x1ffeat(agent): add multi-instance support',
      '2222222bbbb\x1ffix(web): preserve thread order',
      '3333333cccc\x1fchore(release): v0.4.0',
    ].join('\n');

    const notes = buildReleaseNotes({
      tag: 'v0.4.0',
      prevTag: 'v0.3.3',
      repoUrl: 'https://github.com/az-zephyr/slate',
      rawLog,
    });

    assert.equal(
      notes,
      [
        '### Features',
        '',
        '- **agent**: add multi-instance support (1111111)',
        '',
        '### Bug Fixes',
        '',
        '- **web**: preserve thread order (2222222)',
        '',
        '**Full Changelog**: https://github.com/az-zephyr/slate/compare/v0.3.3...v0.4.0',
      ].join('\n'),
    );
  });
});
