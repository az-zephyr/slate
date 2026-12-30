import { z } from 'zod';
import { type DriverType, httpUrlSchema, pathText, shortText } from './shared.ts';

export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const CARD_MAX_ATTACHMENTS = 20;
export const COMMENT_MAX_ATTACHMENTS = 10;

export const IMAGE_ATTACHMENT_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export const attachmentKindSchema = z.enum(['image', 'file']);
export type AttachmentKind = z.infer<typeof attachmentKindSchema>;

export const attachmentCloneSchema = z
  .object({
    projectId: z.string().uuid(),
    attachmentIds: z.array(z.string().uuid()).min(1).max(CARD_MAX_ATTACHMENTS),
  })
  .strict();
export type AttachmentCloneInput = z.infer<typeof attachmentCloneSchema>;

export interface CardAttachment {
  id: string;
  projectId: string;
  cardId: string | null;
  eventId?: string | null;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  url: string;
  localPath: string;
  uploadedByKind: 'human' | 'agent';
  uploadedByName: string;
  createdAt: string;
}

export interface AttachmentPreview {
  attachmentId: string;
  filename: string;
  mimeType: string;
  localPath: string;
  content: string;
  truncated: boolean;
}

export const OUTPUT_CONTENT_MAX_CHARS = 200_000;

export const cardOutputInputSchema = z
  .object({
    label: shortText.optional(),
    path: pathText.optional(),
    branch: z.string().trim().max(200).optional(),
    summary: z.string().trim().max(2000).optional(),
    url: httpUrlSchema(2000).optional(),
    content: z.string().max(OUTPUT_CONTENT_MAX_CHARS).optional(),
    filename: z.string().trim().min(1).max(255).optional(),
    mimeType: z.string().trim().min(1).max(128).optional(),
    attachmentId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasDeliverable = Boolean(val.content !== undefined || val.attachmentId || val.path?.trim() || val.url);
    if (!hasDeliverable) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message:
          'Provide at least one deliverable: content, attachmentId, path, or url (branch-only outputs are not supported; Git changes are shown automatically)',
      });
    }
    if (val.content !== undefined && val.attachmentId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: 'content and attachmentId cannot be provided together',
      });
    }
    if (val.content !== undefined && val.content.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: 'content cannot be empty',
      });
    }
    if (val.content === undefined && (val.filename !== undefined || val.mimeType !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [val.filename !== undefined ? 'filename' : 'mimeType'],
        message: 'filename / mimeType can only be used with content',
      });
    }
  });
export type CardOutputInput = z.infer<typeof cardOutputInputSchema>;

export interface CardOutput {
  id: string;
  label: string;
  path?: string;
  branch?: string;
  summary?: string;
  url?: string;
  attachmentId?: string;
  attachment?: CardAttachment;
  actorKind: 'human' | 'agent';
  actorId: string;
  actorName: string;
  driver?: DriverType;
  createdAt: string;
}

export interface OutputPreview {
  outputId: string;
  label: string;
  path: string;
  filename?: string;
  mimeType?: string;
  localPath?: string;
  content: string;
  truncated: boolean;
}
