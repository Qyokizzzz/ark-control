import type {
  Bot,
  PlayerLinkSettings,
  QqBusiness,
  QqGroup,
  Subscription,
} from '@ark-control/common';
import type { Connection, Database } from '@/infrastructure/database';

export async function registerBotBusiness(
  db: Database,
  connection: Connection,
  botId: string,
  kind: QqBusiness,
) {
  const current = await db.get('bot-businesses', botId, connection);
  if (current?.kinds.includes(kind)) return { entry: current, added: false };
  const entry = await db.put(
    'bot-businesses',
    { id: botId, kinds: [...(current?.kinds ?? []), kind] },
    connection,
  );
  return { entry, added: true };
}

export function attachBotBusinesses(
  bots: Bot[],
  registered: { id: string; kinds: QqBusiness[] }[],
  subscriptions: Pick<Subscription, 'botId'>[],
  groups: Pick<QqGroup, 'id' | 'botId'>[],
  links: Pick<PlayerLinkSettings, 'groupId'>[],
) {
  const byBot = new Map(registered.map(({ id, kinds }) => [id, new Set(kinds)]));
  const botForGroup = new Map(groups.map(({ id, botId }) => [id, botId]));
  const attach = (id: string, kind: QqBusiness) => {
    const kinds = byBot.get(id) ?? new Set<QqBusiness>();
    kinds.add(kind);
    byBot.set(id, kinds);
  };
  for (const { botId } of subscriptions) attach(botId, 'tribe-logs');
  for (const { groupId } of links) {
    const botId = botForGroup.get(groupId);
    if (botId) attach(botId, 'group-commands');
  }
  return bots.map((bot) => ({ ...bot, businesses: [...(byBot.get(bot.id) ?? [])] }));
}
