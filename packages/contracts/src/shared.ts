import { z } from 'zod';

export const cardStatusSchema = z.enum(['todo', 'doing', 'review', 'done']);
export type CardStatus = z.infer<typeof cardStatusSchema>;
export const cardStatusLabels: Record<CardStatus, string> = {
  todo: '待办',
  doing: '进行中',
  review: '待验收',
  done: '已完成',
};

export const agentAllowedStatusSchema = z.enum(['todo', 'doing', 'review']);
export type AgentAllowedStatus = z.infer<typeof agentAllowedStatusSchema>;

export const prioritySchema = z.enum(['high', 'medium', 'low']);
export type Priority = z.infer<typeof prioritySchema>;
export const priorityLabels: Record<Priority, string> = {
  high: '高优先',
  medium: '中优先',
  low: '低优先',
};

export const CARD_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export const cardColorSchema = z.enum(CARD_COLORS);
export type CardColor = z.infer<typeof cardColorSchema>;
export const cardColorLabels: Record<CardColor, string> = {
  red: '红色',
  orange: '橙色',
  yellow: '黄色',
  green: '绿色',
  blue: '蓝色',
  purple: '紫色',
  gray: '灰色',
};

export const driverTypeSchema = z.enum(['codex', 'claude-code', 'antigravity', 'pi-agent']);
export type DriverType = z.infer<typeof driverTypeSchema>;
export const driverLabels: Record<DriverType, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  'pi-agent': 'Pi Agent',
};

// Internal shared primitive schemas (not re-exported from index.ts)
export const shortText = z.string().trim().min(1).max(200);
export const optionalShortText = z.string().trim().max(200).default('');
export const tagSchema = z.string().trim().min(1).max(40);
export const pathText = z.string().trim().max(1000);
export const longText = z.string().trim().max(50000);

export const httpUrlSchema = (max: number) =>
  z
    .string()
    .trim()
    .url()
    .max(max)
    .refine(v => /^https?:\/\//i.test(v), 'Only http/https URLs are supported');
