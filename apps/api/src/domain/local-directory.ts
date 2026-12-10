import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LocalDirectoryPickResult } from '@slate/contracts';
import { HttpError } from '../http/errors.js';

const execFileAsync = promisify(execFile);

const PICK_TIMEOUT_MS = 5 * 60 * 1000;
const PICK_MAX_BUFFER = 64 * 1024;
const DIALOG_PROMPT = '选择本机工作空间目录';

const MACOS_PICK_SCRIPT = [
  'on run argv',
  '  activate',
  `  set promptText to "${DIALOG_PROMPT}"`,
  '  if (count of argv) > 0 and (item 1 of argv) is not "" then',
  '    set defaultLoc to POSIX file (item 1 of argv)',
  '    return POSIX path of (choose folder with prompt promptText default location defaultLoc)',
  '  else',
  '    return POSIX path of (choose folder with prompt promptText)',
  '  end if',
  'end run',
].join('\n');

const WINDOWS_PICK_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  `$dialog.Description = '${DIALOG_PROMPT}'`,
  '$dialog.UseDescriptionForTitle = $true',
  'if ($env:SLATE_INITIAL_DIR -and (Test-Path -LiteralPath $env:SLATE_INITIAL_DIR -PathType Container)) {',
  '  $dialog.SelectedPath = $env:SLATE_INITIAL_DIR',
  '}',
  'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
  '  [Console]::Out.Write($dialog.SelectedPath)',
  '}',
].join('; ');

function expandTilde(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export async function resolveInitialDirectory(rawPath?: string): Promise<string | undefined> {
  const trimmed = rawPath?.trim();
  if (!trimmed) return undefined;
  const resolved = path.resolve(expandTilde(trimmed));
  try {
    const info = await stat(resolved);
    if (info.isDirectory()) return resolved;
    const parent = path.dirname(resolved);
    const parentInfo = await stat(parent);
    return parentInfo.isDirectory() ? parent : undefined;
  } catch {
    return undefined;
  }
}

export function normalizePickedDirectoryPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (trimmed === '/' || /^[a-zA-Z]:[\\/]$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, '');
}

function isExecError(err: unknown): err is { stderr?: string; code?: string | number } {
  return typeof err === 'object' && err !== null;
}

async function pickDirectoryOnMac(initialDir?: string): Promise<LocalDirectoryPickResult> {
  const args = ['-e', MACOS_PICK_SCRIPT, ...(initialDir ? ['--', initialDir] : [])];
  try {
    const { stdout } = await execFileAsync('osascript', args, {
      timeout: PICK_TIMEOUT_MS,
      maxBuffer: PICK_MAX_BUFFER,
    });
    const picked = normalizePickedDirectoryPath(stdout);
    return picked ? { path: picked, cancelled: false } : { path: null, cancelled: true };
  } catch (err) {
    if (isExecError(err)) {
      const stderr = String(err.stderr ?? '');
      if (stderr.includes('(-128)') || /user canceled/i.test(stderr)) {
        return { path: null, cancelled: true };
      }
    }
    throw new HttpError(500, 'Unable to open system directory picker; please enter the path manually');
  }
}

async function pickDirectoryOnWindows(initialDir?: string): Promise<LocalDirectoryPickResult> {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_PICK_SCRIPT],
      {
        timeout: PICK_TIMEOUT_MS,
        maxBuffer: PICK_MAX_BUFFER,
        windowsHide: true,
        env: initialDir ? { ...process.env, SLATE_INITIAL_DIR: initialDir } : process.env,
      },
    );
    const picked = normalizePickedDirectoryPath(stdout);
    return picked ? { path: picked, cancelled: false } : { path: null, cancelled: true };
  } catch {
    throw new HttpError(500, 'Unable to open system directory picker; please enter the path manually');
  }
}

async function pickDirectoryOnLinux(initialDir?: string): Promise<LocalDirectoryPickResult> {
  const zenityArgs = ['--file-selection', '--directory', `--title=${DIALOG_PROMPT}`];
  if (initialDir) zenityArgs.push(`--filename=${initialDir.endsWith('/') ? initialDir : `${initialDir}/`}`);

  try {
    const { stdout } = await execFileAsync('zenity', zenityArgs, {
      timeout: PICK_TIMEOUT_MS,
      maxBuffer: PICK_MAX_BUFFER,
    });
    const picked = normalizePickedDirectoryPath(stdout);
    return picked ? { path: picked, cancelled: false } : { path: null, cancelled: true };
  } catch (err) {
    if (isExecError(err) && err.code === 1) {
      return { path: null, cancelled: true };
    }
    if (!isExecError(err) || err.code !== 'ENOENT') {
      throw new HttpError(500, 'Unable to open system directory picker; please enter the path manually');
    }
  }

  try {
    const kdialogArgs = ['--getexistingdirectory', initialDir ?? homedir(), '--title', DIALOG_PROMPT];
    const { stdout } = await execFileAsync('kdialog', kdialogArgs, {
      timeout: PICK_TIMEOUT_MS,
      maxBuffer: PICK_MAX_BUFFER,
    });
    const picked = normalizePickedDirectoryPath(stdout);
    return picked ? { path: picked, cancelled: false } : { path: null, cancelled: true };
  } catch (err) {
    if (isExecError(err) && err.code === 1) {
      return { path: null, cancelled: true };
    }
    throw new HttpError(500, 'No system directory picker (zenity / kdialog) found; please enter the path manually');
  }
}

export async function pickLocalDirectory(initialPath?: string): Promise<LocalDirectoryPickResult> {
  const initialDir = await resolveInitialDirectory(initialPath);
  if (process.platform === 'darwin') return pickDirectoryOnMac(initialDir);
  if (process.platform === 'win32') return pickDirectoryOnWindows(initialDir);
  return pickDirectoryOnLinux(initialDir);
}
