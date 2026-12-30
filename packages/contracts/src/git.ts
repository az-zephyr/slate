import { z } from 'zod';

export const cardGitFileStatusSchema = z.enum(['A', 'M', 'D', 'R', '?']);
export type CardGitFileStatus = z.infer<typeof cardGitFileStatusSchema>;

export interface CardGitFile {
  path: string;
  oldPath?: string;
  status: CardGitFileStatus;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface CardGitSummary {
  available: boolean;
  branch: string | null;
  baseBranch: string | null;
  merged: boolean;
  commitsAhead: number;
  commitsBehind: number;
  files: CardGitFile[];
  untrackedTotal: number;
  untrackedTruncated: boolean;
}

export interface CardGitFileDiff {
  path: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

export const cardGitDiffQuerySchema = z
  .object({
    path: z.string().trim().min(1).max(1024),
  })
  .strict();

export type CardGitDiffQuery = z.infer<typeof cardGitDiffQuerySchema>;
