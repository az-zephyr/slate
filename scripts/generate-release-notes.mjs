import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFile = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(currentFile), '..');

const SECTIONS = [
  { title: 'Features', types: new Set(['feat']) },
  { title: 'Bug Fixes', types: new Set(['fix']) },
  { title: 'Performance', types: new Set(['perf']) },
  { title: 'UI & Styling', types: new Set(['style']) },
  { title: 'Refactors', types: new Set(['refactor']) },
  { title: 'Documentation', types: new Set(['docs']) },
  { title: 'Tests & CI', types: new Set(['test', 'ci', 'build']) },
  { title: 'Other Changes', types: new Set(['chore', 'other']) },
];

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function getRepoWebUrl() {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!raw) return '';
  return raw.replace(/^git\+/, '').replace(/\.git$/, '');
}

function findPreviousTag(tag) {
  try {
    return git(['describe', '--tags', '--abbrev=0', `${tag}^`]);
  } catch {
    return '';
  }
}

function parseCommit(hash, subject) {
  const shortHash = hash.slice(0, 7);
  const match = subject.match(/^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i);
  if (!match) {
    return { type: 'other', scope: '', breaking: false, summary: subject, shortHash };
  }
  const type = (match[1] ?? 'other').toLowerCase();
  const scope = (match[2] ?? '').trim();
  const breaking = Boolean(match[3]);
  const summary = (match[4] ?? subject).trim();
  return { type, scope, breaking, summary, shortHash };
}

function formatLine(commit) {
  const prefix = commit.scope ? `**${commit.scope}**: ` : '';
  const breakingTag = commit.breaking ? '[BREAKING] ' : '';
  return `- ${breakingTag}${prefix}${commit.summary} (${commit.shortHash})`;
}

function readCustomReleaseNotes(tag, repoRoot = root) {
  const safeTag = path.basename(tag);
  if (!safeTag || safeTag !== tag) return '';
  const notesPath = path.join(repoRoot, 'docs', 'releases', `${safeTag}.md`);
  if (!existsSync(notesPath)) return '';
  return readFileSync(notesPath, 'utf8').trim();
}

export function buildReleaseNotes({ tag, prevTag = '', repoUrl = '', customNotes = '', rawLog = '' }) {
  const trimmedCustom = customNotes.trim();
  const fullChangelogLine = repoUrl && prevTag ? `**Full Changelog**: ${repoUrl}/compare/${prevTag}...${tag}` : '';

  if (trimmedCustom) {
    if (fullChangelogLine && !trimmedCustom.includes('**Full Changelog**:')) {
      return `${trimmedCustom}\n\n${fullChangelogLine}`;
    }
    return trimmedCustom;
  }

  const buckets = new Map(SECTIONS.map(section => [section.title, []]));

  for (const line of rawLog.split('\n')) {
    if (!line) continue;
    const [hash, subject] = line.split('\x1f');
    if (!hash || !subject) continue;

    const commit = parseCommit(hash, subject);
    if (commit.type === 'chore' && commit.scope === 'release') continue;

    const section = SECTIONS.find(item => item.types.has(commit.type)) ?? SECTIONS[SECTIONS.length - 1];
    buckets.get(section.title)?.push(formatLine(commit));
  }

  const output = [];
  for (const section of SECTIONS) {
    const items = buckets.get(section.title) ?? [];
    if (items.length === 0) continue;
    output.push(`### ${section.title}`, '', ...items, '');
  }

  if (fullChangelogLine) {
    output.push(fullChangelogLine);
  }

  return output.join('\n').trim();
}

function main() {
  const tag = process.argv[2];
  if (!tag) {
    console.error('Usage: node scripts/generate-release-notes.mjs <tag> [prevTag]');
    process.exit(1);
  }

  const prevTag = process.argv[3] ?? findPreviousTag(tag);
  const repoUrl = getRepoWebUrl();
  const customNotes = readCustomReleaseNotes(tag);
  const rawLog = customNotes
    ? ''
    : git(['log', '--no-merges', '--format=%H%x1f%s', prevTag ? `${prevTag}..${tag}` : tag]);
  const notes = buildReleaseNotes({ tag, prevTag, repoUrl, customNotes, rawLog });

  process.stdout.write(`${notes}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  main();
}
