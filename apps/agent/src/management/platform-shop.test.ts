import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentInstance } from '@ark-control/common';
import { IndependentShopBridge, checkIndependentShop } from './independent-shop';
import { pluginDirectory } from './shop';

it('requires the matching plugin and routes the platform queue separately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shop-platform-'));
  try {
    const map = { id: randomUUID(), shopMode: 'platform' } as AgentInstance;
    await expect(checkIndependentShop(root, map)).rejects.toThrow(/ArkShop/);
    const folder = pluginDirectory(root, map.id, 'ArkShop');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'ArkShop.dll'), 'test');
    await writeFile(join(folder, 'PluginInfo.json'), '{"ArkControlPlatform":1}');
    await checkIndependentShop(root, map);
    await expect(checkIndependentShop(root, { ...map, shopMode: 'arkshop' })).rejects.toThrow(
      /ArkShop/,
    );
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
    const bridge = new IndependentShopBridge(root, { request });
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
