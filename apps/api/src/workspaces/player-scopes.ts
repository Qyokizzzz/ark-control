import { playerScope, playerScopes } from '@ark-control/common';
import type { Database } from '@/infrastructure';
import { allowed, gameTarget } from './access';

export async function readablePlayerScopes(db: Database) {
  const instances = await db.list('instances');
  const permitted = new Set(
    instances.filter((instance) => allowed('players.read', gameTarget(instance))).map(playerScope),
  );
  return playerScopes(instances).filter(({ id }) => permitted.has(id));
}
