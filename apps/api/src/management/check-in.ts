import { shopRecord } from '@ark-control/common';
import type { Database, Connection } from '@/infrastructure';

export async function publishedCheckInTiers(db: Database, scope: string, connection?: Connection) {
  const publication = (await db.get('shop-publications', scope, connection))?.publicationId;
  const draft = publication ? null : await db.get('shop-drafts', scope, connection);
  const published = publication
    ? await db.get('shop-history', publication, connection)
    : !draft?.publishedRevision
      ? null
      : draft.publishedRevision === draft.revision
        ? draft
        : (await db.listBy('shop-history', 'scopeId', scope, connection)).find(
            (item) => item.revision === draft.publishedRevision,
          );
  if (!published || published.scopeId !== scope) return [];
  return Object.entries(shopRecord(shopRecord(published.config.General).Permissions)).map(
    ([name, data]) => {
      const { Amount, CheckIn, PriceMultiplier } = shopRecord(data);
      return {
        name,
        PriceMultiplier: typeof PriceMultiplier === 'number' ? PriceMultiplier : 1,
        Amount: typeof Amount === 'number' ? Amount : undefined,
        CheckIn: typeof CheckIn === 'number' ? CheckIn : undefined,
      };
    },
  );
}
