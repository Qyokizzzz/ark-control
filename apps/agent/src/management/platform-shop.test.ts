import { PlatformCatalogs } from './platform-catalog';
import { rcon } from '@/rcon';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentInstance } from '@ark-control/common';
import { PlatformBridge, checkPlatformShop } from './platform-bridge';
import { pluginDirectory } from './shop';

vi.mock('@/rcon', () => ({ rcon: vi.fn(async () => 'Reloaded config') }));

it('retries a delivered sale with the same ID after expiry and accepts a zero balance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sales-'));
  const map = { id: randomUUID() };
  const directory = join(root, 'instances', map.id, 'ShooterGame', 'Saved', 'ArkShopPlatform');
  const sale = {
    id: randomUUID(),
    steamId: '76561198000000001',
    kind: 'delivered-buy',
    publicationId: randomUUID(),
    product: 'food',
    amount: 200,
    quantity: 2,
    before: 200,
    after: 0,
    occurredAt: 1700000000000,
    expiresAt: 1700000025000,
  };
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ ok: true, version: 2, balance: 0 });
  const bridge = new PlatformBridge(root, { request });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await mkdir(directory, { recursive: true });
    const path = join(directory, sale.occurredAt + '.' + sale.id + '.sale.json');
    await writeFile(path, JSON.stringify(sale));
    await bridge.cycle([map]);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(sale);
    await bridge.cycle([map]);
    await bridge.cycle([map]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
    expect(
      JSON.parse(await readFile(join(directory, sale.id + '.settled.json'), 'utf8')),
    ).toMatchObject({ balance: 0 });
    for (const extra of [
      { kind: 'delivered-sell', after: 400 },
      { kind: 'delivered-kit', amount: 0, quantity: 1, kitRemaining: 1, kitPoints: 50, after: 250 },
    ]) {
      const next = { ...sale, ...extra, id: randomUUID() };
      await writeFile(
        join(directory, next.occurredAt + '.' + next.id + '.sale.json'),
        JSON.stringify(next),
      );
      await bridge.cycle([map]);
      expect(request.mock.calls.at(-1)?.[1]).toMatchObject(next);
    }
    const pending = { ...sale, id: randomUUID() };
    const prefix = join(directory, pending.occurredAt + '.' + pending.id + '.intent');
    await writeFile(prefix + '.json', JSON.stringify(pending));
    const calls = request.mock.calls.length;
    await bridge.cycle([map]);
    expect(request).toHaveBeenCalledTimes(calls);
    const review = prefix + '.item.review.json';
    await writeFile(review, JSON.stringify(pending));
    request.mockRejectedValueOnce(new Error('offline'));
    await bridge.cycle([map]);
    expect(JSON.parse(await readFile(review, 'utf8'))).toEqual(pending);
    await bridge.cycle([map]);
    expect(request.mock.calls.at(-1)).toEqual([
      '/management/platform/' + map.id + '/review',
      { order: pending, error: 'item' },
    ]);
    await expect(readFile(review)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(await readFile(prefix + '.json', 'utf8'))).toEqual(pending);
    const buy = { ...sale, id: randomUUID(), kind: 'buy', expiresAt: Date.now() + 25000 };
    await writeFile(join(directory, buy.id + '.request.json'), JSON.stringify(buy));
    request.mockResolvedValueOnce({ ok: true, balance: 0, localSales: true, groups: ['VIP'] });
    await bridge.cycle([map]);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'buy', supportsLocalSales: true });
    expect(JSON.parse(await readFile(join(directory, buy.id + '.reply.json'), 'utf8'))).toEqual({
      ok: true,
      balance: 0,
      localSales: true,
      groups: ['VIP'],
    });
  } finally {
    log.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('points maps to one immutable group revision and refreshes running maps only once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'catalog-'));
  try {
    let publication = randomUUID();
    const maps = [1, 2].map(
      () =>
        ({
          id: randomUUID(),
          plugins: { installed: ['arkshop'] },
          status: 'running',
          clusterId: 'demo',
          platformPublication: publication,
        }) as AgentInstance,
    );
    const file = (map: AgentInstance) =>
      join(pluginDirectory(root, map.id, 'ArkShop'), 'config.json');
    for (const map of maps) {
      const folder = pluginDirectory(root, map.id, 'ArkShop');
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'ArkShop.dll'), 'test');
      await writeFile(join(folder, 'PluginInfo.json'), '{"ArkControlPlatform":1,"Version":4.03}');
      await writeFile(file(map), '{"Mysql":{"password":"private"}}');
      if (map === maps[0]) {
        const ui = pluginDirectory(root, map.id, 'ArkShopUI');
        await mkdir(ui, { recursive: true });
        await writeFile(join(ui, 'ArkShopUI.dll'), 'test');
        await writeFile(join(ui, 'config.json'), '{"Other":1}');
      } else {
        await writeFile(join(folder, 'ShopModBridge.enabled'), 'test');
      }
    }
    const request = vi.fn().mockImplementation(async () => ({
      id: publication,
      scopeId: 'cluster:demo',
      config: { ShopItems: {} },
      uiKey: 'F3',
    }));
    const catalogs = new PlatformCatalogs(root, { request }, randomUUID());
    await Promise.all(maps.map((m) => catalogs.prepare(m)));
    expect(request).toHaveBeenCalledTimes(1);
    const a = file(maps[0]!),
      b = file(maps[1]!);
    const before = await readFile(a, 'utf8');
    expect(JSON.parse(before)).toEqual({ ArkControlCatalog: publication });
    expect(
      JSON.parse(
        await readFile(join(root, 'arkshop-catalogs', publication, 'config.json'), 'utf8'),
      ),
    ).toMatchObject({
      General: {},
      Messages: {},
      ShopItems: {},
      ArkControlPublication: publication,
    });
    expect(await readFile(a, 'utf8')).toBe(await readFile(b, 'utf8'));
    expect(
      JSON.parse(
        await readFile(
          join(pluginDirectory(root, maps[0]!.id, 'ArkShopUI'), 'config.json'),
          'utf8',
        ),
      ),
    ).toEqual({ Other: 1, UiKey: 'F3' });
    expect(
      JSON.parse(
        await readFile(
          join(pluginDirectory(root, maps[1]!.id, 'ArkShopUI'), 'config.json'),
          'utf8',
        ),
      ),
    ).toEqual({ UiKey: 'F3' });
    await expect(catalogs.prepare({ ...maps[0]!, clusterId: 'other' })).rejects.toThrow('互通组');
    publication = randomUUID();
    for (const map of maps) map.platformPublication = publication;
    await catalogs.cycle(maps, new Set([maps[1]!.id]));
    expect(await readFile(b, 'utf8')).toBe(before);
    expect(JSON.parse(await readFile(a, 'utf8')).ArkControlCatalog).toBe(publication);
    await catalogs.cycle(maps, new Set());
    await catalogs.cycle(maps, new Set());
    expect(rcon).toHaveBeenCalledTimes(2);
    const tierMap = { ...maps[0]!, platformPublication: randomUUID() };
    request.mockResolvedValueOnce({
      id: tierMap.platformPublication,
      scopeId: 'cluster:demo',
      config: { General: { Permissions: { Default: { PriceMultiplier: 1 } } }, ShopItems: {} },
    });
    await expect(catalogs.prepare(tierMap)).rejects.toThrow('4.06');
    expect(await readFile(a, 'utf8')).toBe(await readFile(b, 'utf8'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('routes paid suicide without any installed shop or published catalog', async () => {
  const root = await mkdtemp(join(tmpdir(), 'command-payments-'));
  try {
    const map = { id: randomUUID() };
    const dir = join(root, 'instances', map.id, 'ShooterGame', 'Saved', 'ArkControlPayments');
    await mkdir(dir, { recursive: true });
    const id = randomUUID(),
      steamId = '76561198258861532';
    const request = vi.fn().mockResolvedValue({ ok: true, balance: 22 });
    const bridge = new PlatformBridge(root, { request });
    await writeFile(
      join(dir, id + '.request.json'),
      JSON.stringify({ id, steamId, kind: 'suicide', amount: 100, expiresAt: Date.now() + 20000 }),
    );
    await bridge.cycle([map]);
    expect(request).toHaveBeenCalledWith(
      '/management/platform/' + map.id + '/request',
      expect.objectContaining({ kind: 'suicide', amount: 100, steamId }),
    );
    expect(JSON.parse(await readFile(join(dir, id + '.reply.json'), 'utf8'))).toEqual({
      ok: true,
      balance: 22,
    });
    const receipt = { id, steamId, outcome: 'failed', reason: 'player left' };
    await writeFile(join(dir, id + '.receipt.json'), JSON.stringify(receipt));
    await bridge.cycle([map]);
    expect(request).toHaveBeenLastCalledWith(
      '/management/platform/' + map.id + '/receipt',
      receipt,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('requires the matching plugin and routes the platform queue separately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shop-platform-'));
  try {
    const map = { id: randomUUID() } as AgentInstance;
    await expect(checkPlatformShop(root, map)).rejects.toThrow(/ArkShop/);
    const folder = pluginDirectory(root, map.id, 'ArkShop');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'ArkShop.dll'), 'test');
    await writeFile(join(folder, 'PluginInfo.json'), '{"ArkControlPlatform":1}');
    await checkPlatformShop(root, map);
    const dir = join(root, 'instances', map.id, 'ShooterGame', 'Saved', 'ArkShopPlatform');
    await mkdir(dir, { recursive: true });
    const id = randomUUID(),
      steamId = '76561198258861532';
    await writeFile(
      join(dir, id + '.request.json'),
      JSON.stringify({
        id,
        steamId,
        kind: 'buy',
        product: 'food',
        amount: 500,
        expiresAt: Date.now() + 20000,
      }),
    );
    const request = vi.fn().mockResolvedValue({ ok: true, balance: 42, version: 7, kits: {} });
    const bridge = new PlatformBridge(root, { request });
    await bridge.cycle([map]);
    expect(request).toHaveBeenCalledWith(
      '/management/platform/' + map.id + '/request',
      expect.objectContaining({ id, steamId, quantity: 1 }),
    );
    expect(JSON.parse(await readFile(join(dir, id + '.reply.json'), 'utf8'))).toMatchObject({
      balance: 42,
      version: 7,
    });
    const receipt = { id, steamId, outcome: 'delivered', reason: 'ok' };
    await writeFile(join(dir, id + '.receipt.json'), JSON.stringify(receipt));
    await bridge.cycle([map]);
    await bridge.cycle([map]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(
      '/management/platform/' + map.id + '/receipt',
      receipt,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
