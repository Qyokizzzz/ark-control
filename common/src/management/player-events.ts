import { z } from 'zod';

export const steamIdSchema = z.string().regex(/^765\d{14}$/);
export const playerIdentitySchema = z.object({
  steamId: steamIdSchema,
  steamName: z.string().max(120),
  gameName: z.string().max(120),
});
export const playerEventSchema = z.object({
  id: z.uuid(),
  at: z.iso.datetime(),
  player: playerIdentitySchema,
});
export type PlayerIdentity = z.infer<typeof playerIdentitySchema>;
