import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { AgentInstance, ShopDraft } from '@ark-control/common';
import {
  arkShopUiKeySchema,
  playerScope,
  publicShopConfig,
  validateShopConfig,
} from '@ark-control/common';
import type { AgentClient } from '@/client';
import { ensureSafeParent, inside } from '@/files';
import { rcon } from '@/rcon';
import { checkIndependentShop } from './independent-shop';
import { permissionsSignature, pluginDirectory, readShopUi } from './shop';

type Snapshot = { file: string; key: ShopDraft['uiKey']; scope: string };
function endpoint(map: AgentInstance) {
  return '/management/platform/' + map.id + '/catalog/' + map.platformPublication;
}
async function info(path: string) {
  const file = await lstat(path, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (file && !file.isFile()) throw new Error('配置路径必须是普通文件。');
  return file;
}

// Swap only after the complete file is ready for ArkShop.Reload.
async function replace(path: string, text: string) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export class PlatformCatalogs {
  private readonly snapshots = new Map<string, Promise<Snapshot>>();
  private readonly attempts = new Map<string, { id: string; next: number; loaded: boolean }>();
  private readonly pending = new Map<string, Promise<void>>();
  constructor(
    private readonly root: string,
    private readonly client: Pick<AgentClient, 'request'>,
    private readonly hostId: string,
  ) {}

  private async download(map: AgentInstance, id: string): Promise<Snapshot> {
    const result = await this.client.request<
      Pick<ShopDraft, 'id' | 'scopeId' | 'config' | 'uiKey'>
    >(endpoint(map));
    if (result.id !== id || result.scopeId !== playerScope(map))
      throw new Error('商店发布版本或互通组不符。');
    const config = publicShopConfig(result.config);
    const errors = validateShopConfig(config);
    if (errors.length) throw new Error(errors[0]);
    const key = arkShopUiKeySchema.optional().parse(result.uiKey);
    const file = inside(this.root, 'arkshop-catalogs', id, 'config.json');
    await ensureSafeParent(this.root, file);
    const text = JSON.stringify({
      General: {},
      Messages: {},
      ShopItems: {},
      SellItems: {},
      Kits: {},
      ...config,
      ArkControlPublication: id,
    });
    if (!(await info(file)) || (await readFile(file, 'utf8')) !== text) await replace(file, text);
    return { file, key, scope: result.scopeId };
  }
  private async apply(map: AgentInstance, id: string) {
    await checkIndependentShop(this.root, map);
    let saved = this.snapshots.get(id);
    if (!saved) {
      saved = this.download(map, id).catch((e: unknown) => {
        this.snapshots.delete(id);
        throw e;
      });
      this.snapshots.set(id, saved);
    }
    const { file, key, scope } = await saved;
    if (scope !== playerScope(map)) throw new Error('商店互通组不符。');
    const path = inside(pluginDirectory(this.root, map.id, 'ArkShop'), 'config.json');
    await ensureSafeParent(this.root, path);
    const ui = key ? await readShopUi(this.root, map.id) : null;
    const prev = await info(path);
    const source = await info(file);
    if (!source) {
      this.snapshots.delete(id);
      throw new Error('共享配置已丢失，等待重新同步。');
    }
    const reference = JSON.stringify({ ArkControlCatalog: id });
    const old = prev ? await readFile(path, 'utf8') : null;
    if (old !== reference) {
      if (old !== null && !/^\{"ArkControlCatalog":"[a-f0-9-]{36}"\}$/.test(old)) {
        const backup = inside(this.root, 'shop-backups', map.id, randomUUID() + '.json');
        await ensureSafeParent(this.root, backup);
        await writeFile(backup, old, { flag: 'wx', mode: 0o600 });
      }
      await replace(path, reference);
    }
    if (ui && ui.snapshot.key !== key)
      await replace(ui.path, JSON.stringify({ ...ui.config, UiKey: key }, null, 2));
  }
  async prepare(map: AgentInstance) {
    if (map.shopMode !== 'platform' || !map.platformPublication) return;
    await this.pending.get(map.id);
    this.attempts.delete(map.id);
    await this.apply(map, map.platformPublication);
  }
  private async sync(map: AgentInstance, publication: string, signature: string, loaded: boolean) {
    let error: string | undefined;
    let permissionsDatabase: string | null = null;
    try {
      if (!loaded) {
        await this.apply(map, publication);
        const reply = await rcon(map.rconPort, map.rconPassword, 'ArkShop.Reload');
        if (!/Reloaded config/i.test(reply))
          throw new Error('ArkShop 未确认重载，请检查 DLL 和启动日志。');
        loaded = true;
      }
      permissionsDatabase = await permissionsSignature(this.root, map.id, this.hostId);
    } catch (e) {
      error = (e instanceof Error ? e.message : '商店同步失败。').slice(0, 500);
    }
    try {
      await this.client.request(endpoint(map) + '/status', { permissionsDatabase, error });
    } catch {
      error = '商店同步状态上报失败。';
    }
    if (error) console.warn(map.name, error);
    this.attempts.set(map.id, {
      id: signature,
      loaded,
      next: Date.now() + (error ? 30000 : 6 * 3600000),
    });
  }
  async cycle(maps: AgentInstance[], busy: Set<string>) {
    const active = new Set(maps.map((m) => m.platformPublication));
    for (const id of this.snapshots.keys()) if (!active.has(id)) this.snapshots.delete(id);
    const running = new Set(
      maps.filter((m) => m.status === 'running' && m.platformPublication).map((m) => m.id),
    );
    for (const id of this.attempts.keys()) if (!running.has(id)) this.attempts.delete(id);
    await Promise.all(
      maps.map(async (map) => {
        const id = map.platformPublication;
        if (
          map.shopMode !== 'platform' ||
          !id ||
          map.status !== 'running' ||
          busy.has(map.id) ||
          this.pending.has(map.id)
        )
          return;
        const signature = id + ':' + map.pid;
        const last = this.attempts.get(map.id);
        if (last?.id === signature && last.next > Date.now()) return;
        const job = this.sync(map, id, signature, last?.id === signature && last.loaded);
        this.pending.set(map.id, job);
        try {
          await job;
        } finally {
          this.pending.delete(map.id);
        }
      }),
    );
  }
}
