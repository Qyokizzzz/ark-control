import { z } from 'zod';

export const qqBusinessSchema = z.enum(['tribe-logs', 'group-commands']);
export type QqBusiness = z.infer<typeof qqBusinessSchema>;
export const qqBusinessLabels: Record<QqBusiness, string> = {
  'tribe-logs': '部落日志',
  'group-commands': '群指令',
};
