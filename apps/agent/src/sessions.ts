import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { atomicJson } from './local.js';

export const sessionIdSchema = z.string().trim().min(1).max(200);

const bindingSchema = z.object({
  sessionId: sessionIdSchema,
  lastEventId: z.string().uuid(),
  lastEventSeq: z.string().regex(/^\d+$/),
  workDir: z.string().min(1).optional(),
  lastCardVersion: z.number().int().nonnegative().optional(),
  lastAttachmentIds: z.array(z.string()).optional(),
  updatedAt: z.string(),
});
export type SessionBinding = z.infer<typeof bindingSchema>;

const storeSchema = z.object({
  version: z.literal(2),
  cards: z.record(z.string().uuid(), bindingSchema),
});

export class CardSessions {
  private cards: Record<string, SessionBinding> = {};
  private saves = Promise.resolve();
  constructor(private readonly file: string) {}

  async init() {
    try {
      const parsed = storeSchema.parse(JSON.parse(await readFile(this.file, 'utf8')));
      this.cards = parsed.cards;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cards = {};
        return;
      }
      // Ignore incompatible v1 session store and start fresh.
      this.cards = {};
    }
  }

  get(cardId: string): SessionBinding | undefined {
    return this.cards[cardId];
  }

  async set(cardId: string, binding: SessionBinding) {
    this.cards[cardId] = bindingSchema.parse(binding);
    const snapshot = structuredClone({ version: 2 as const, cards: this.cards });
    this.saves = this.saves.catch(() => {}).then(() => atomicJson(this.file, snapshot));
    await this.saves;
  }
}
