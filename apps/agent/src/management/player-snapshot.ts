import { lstat, readFile, realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { z } from 'zod';
import type { AgentInstance, PlayerPresence } from '@ark-control/common';
import { inside } from '@/files';

// The bridge supplies identity and presence only. Never accept balances or a
// ledger signature from a game log.
const snapshotSchema = z.object({
  sampledAt: z.iso.datetime(),
  players: z
    .array(
      z.object({
        steamId: z.string().regex(/^765\d{14}$/),
        name: z.string().max(120),
        ip: z.ipv4().optional(),
        tribeId: z.string().max(50).optional(),
        tribeName: z.string().max(150).optional(),
      }),
    )
    .max(500),
});

export async function readPlayerSnapshot(
  root: string,
  instance: Pick<AgentInstance, 'id' | 'startedAt'>,
): Promise<PlayerPresence | null> {
  const folder = inside(root, 'instances', instance.id, 'ShooterGame', 'Saved');
  // Prefer tribe bridge data, which includes the address observed by the game.
  return (
    (await readSnapshot(inside(folder, 'Logs', 'ArkControlPlayers.json'), instance, 60000)) ??
    readSnapshot(inside(folder, 'ArkControlQqCommands', 'players.json'), instance, 15000)
  );
}

async function readSnapshot(
  path: string,
  instance: Pick<AgentInstance, 'id' | 'startedAt'>,
  maxAge: number,
): Promise<PlayerPresence | null> {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > 1024 * 1024 || relative(path, await realpath(path)))
      return null;
    const result = snapshotSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
    if (!result.success) return null;
    const sampled = Date.parse(result.data.sampledAt);
    const age = Date.now() - sampled;
    if (
      age < 0 ||
      age >= maxAge ||
      (instance.startedAt && sampled < Date.parse(instance.startedAt))
    )
      return null;
    return { ...result.data, instanceId: instance.id, source: 'bridge' };
  } catch {
    // Missing or partially replaced snapshots use the same fallback as stale ones.
    return null;
  }
}
