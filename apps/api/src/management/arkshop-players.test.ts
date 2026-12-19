import { describe, expect, it } from 'vitest';
import type { Instance, Json, PlayerPresence } from '@ark-control/common';
import { activeVipGroups, arkShopVipGroups, preferredPlayerMap } from './arkshop-players';

const shopConfig = (groups: Record<string, Json>) => ({
  General: { TimedPointsReward: { Groups: groups } },
});

describe('ArkShop VIP groups', () => {
  it('only grants active VIP levels, including a permanent level', () => {
    const now = Date.now();
    expect(
      activeVipGroups(
        {
          vip: [
            { group: 'expired', expiresAt: new Date(now).toISOString() },
            { group: 'vip1', expiresAt: new Date(now + 1000).toISOString() },
            { group: 'svip', expiresAt: null },
          ],
        },
        now,
      ),
    ).toEqual(['Default', 'vip1', 'svip']);
  });
  it('uses the saved Groups keys and filters out reserved or invalid names', () => {
    const draft = shopConfig({
      Default: { Amount: 1 },
      vip1: { Amount: 2 },
      vip10: { Amount: 11 },
      svip: { Amount: 15 },
      Admins: { Amount: 20 },
      Everyone: { Amount: 1 },
      'bad group': { Amount: 1 },
    });
    expect(arkShopVipGroups(draft, ['LegacyVip'])).toEqual(['vip1', 'vip10', 'svip']);
    expect(arkShopVipGroups(shopConfig({ Default: { Amount: 1 } }), ['VIP'])).toEqual([]);
  });

  it('uses only platform settings when Groups is absent', () => {
    expect(arkShopVipGroups(undefined, ['VIP', 'Default', 'Admins'])).toEqual(['VIP']);
  });
});

describe('ArkShop player task routing', () => {
  const now = Date.UTC(2026, 10, 30, 12);
  const steamId = '76561198000000001';
  const first = { id: 'first', status: 'running' } as Instance;
  const online = { id: 'online', status: 'running' } as Instance;
  const sample = (instanceId: string, age: number, id = steamId): PlayerPresence => ({
    instanceId,
    sampledAt: new Date(now - age).toISOString(),
    source: 'rcon',
    players: [{ steamId: id, name: 'Player' }],
  });

  it('targets the latest matching map instead of the first running map', () => {
    const presence = [
      sample(first.id, 25000),
      sample('other-scope', 1000),
      sample(online.id, 10000),
    ];
    expect(preferredPlayerMap([first, online], presence, steamId, now)).toEqual(online);
  });

  it('falls back for offline players and ignores maps outside the allowed targets', () => {
    const presence = [sample(online.id, 61000), sample(first.id, 1000, '76561198000000002')];
    expect(preferredPlayerMap([first, online], presence, steamId, now)).toEqual(first);
    expect(preferredPlayerMap([first, online], presence, steamId, now, online.id)).toEqual(online);
    expect(preferredPlayerMap([first], [sample(online.id, 1000)], steamId, now)).toEqual(first);
  });
});
