import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatRelativeTime,
  formatShortDateTime,
  interpolate,
  normalizeLocale,
  resolveInitialLocale,
} from '../src/i18n/core.ts';

test('normalizeLocale maps zh/en variants and rejects unknown values', () => {
  assert.equal(normalizeLocale('zh'), 'zh-CN');
  assert.equal(normalizeLocale('zh-CN'), 'zh-CN');
  assert.equal(normalizeLocale('zh-Hans-CN'), 'zh-CN');
  assert.equal(normalizeLocale('en'), 'en');
  assert.equal(normalizeLocale('en-US'), 'en');
  assert.equal(normalizeLocale('EN_gb'), 'en');
  assert.equal(normalizeLocale('fr-FR'), null);
  assert.equal(normalizeLocale(''), null);
  assert.equal(normalizeLocale(null), null);
});

test('resolveInitialLocale prefers stored locale, then navigator languages, then zh-CN fallback', () => {
  assert.equal(resolveInitialLocale('en', ['zh-CN']), 'en');
  assert.equal(resolveInitialLocale('zh-CN', ['en-US']), 'zh-CN');
  assert.equal(resolveInitialLocale(null, ['en-US', 'zh-CN']), 'en');
  assert.equal(resolveInitialLocale(null, ['fr-FR', 'en-GB']), 'en');
  assert.equal(resolveInitialLocale(null, ['fr-FR', 'ja-JP']), 'zh-CN');
  assert.equal(resolveInitialLocale(undefined, 'en-US'), 'en');
  assert.equal(resolveInitialLocale(undefined, undefined), 'zh-CN');
});

test('interpolate replaces named placeholders and preserves missing keys', () => {
  assert.equal(interpolate('共 {count} 项任务', { count: 5 }), '共 5 项任务');
  assert.equal(interpolate('{name} ({driver})', { name: 'Codex', driver: 'codex' }), 'Codex (codex)');
  assert.equal(interpolate('Hello {missing}', {}), 'Hello {missing}');
});

test('formatRelativeTime and formatShortDateTime format according to locale', () => {
  const now = new Date('2026-12-09T12:00:00.000Z');
  assert.equal(formatRelativeTime('2026-12-09T11:59:30.000Z', 'zh-CN', now), '刚刚');
  assert.equal(formatRelativeTime('2026-12-09T11:59:30.000Z', 'en', now), 'just now');
  assert.equal(formatRelativeTime('2026-12-09T11:45:00.000Z', 'zh-CN', now), '15 分钟前');
  assert.equal(formatRelativeTime('2026-12-09T11:45:00.000Z', 'en', now), '15m ago');
  assert.equal(formatRelativeTime('2026-12-09T09:00:00.000Z', 'zh-CN', now), '3 小时前');
  assert.equal(formatRelativeTime('2026-12-09T09:00:00.000Z', 'en', now), '3h ago');
  assert.equal(formatRelativeTime('2026-12-07T12:00:00.000Z', 'zh-CN', now), '2 天前');
  assert.equal(formatRelativeTime('2026-12-07T12:00:00.000Z', 'en', now), '2d ago');

  const earlierDay = '2026-12-01T08:30:00.000Z';
  const zhDate = formatShortDateTime(earlierDay, 'zh-CN', now);
  const enDate = formatShortDateTime(earlierDay, 'en', now);
  assert.match(zhDate, /\d+\/\d+\s+\d{2}:\d{2}/);
  assert.match(enDate, /[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}/);
});
