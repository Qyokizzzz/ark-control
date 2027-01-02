import { randomUUID } from 'node:crypto';
import {
  classifyShop,
  playerScopes,
  playerScope,
  publicShopConfig,
  shopCounts,
  validateShopConfig,
} from '@ark-control/common';
import type { ShopFileCommand, ShopLibraryView, ShopDraft } from '@ark-control/common';
import type { ControlService } from '@/control';
import { BusinessError } from '@/infrastructure/errors';
import type { Connection, Database, RecordMap } from '@/infrastructure/database';
import { allowed, gameTarget } from '@/workspaces/access';

type Library = RecordMap['shop-library'];
type FileEntry = Library['files'][number];
type Config = ShopDraft['config'];
type Operation = { revision: number; command: ShopFileCommand } | { download: string } | undefined;
const fail = (message: string): never => {
  throw new BusinessError('SHOP_INVALID', message, 409);
};
async function snapshot(
  db: Database,
  c: Connection,
  config: Config,
  filename: string,
  updatedAt = new Date().toISOString(),
) {
  const id = randomUUID();
  await db.put('shop-files', { id, config }, c);
  return { id, filename, updatedAt, ...shopCounts(config) };
}

// Import each scope separately. Never publish a pending draft during migration.
async function migrate(db: Database, c: Connection, names: Map<string, string>) {
  const lib: Library = { id: 'index', revision: 1, files: [], bindings: {}, keys: {} };
  const drafts = await db.list('shop-drafts', c);
  const publications = await db.list('shop-publications', c);
  const byScope = new Map(drafts.map((d) => [d.scopeId, d]));
  const add = async (d: ShopDraft, live: boolean) => {
    const scope = d.scopeId;
    const name = (names.get(scope) ?? scope) + ' 商城' + (live ? '' : '（未发布草稿）');
    const id = randomUUID();
    lib.files.push({
      id,
      name,
      anchor: scope,
      versions: [await snapshot(db, c, publicShopConfig(d.config), name + '.json', d.updatedAt)],
    });
    if (live) lib.bindings[scope] = id;
  };
  for (const p of publications) {
    if (!p.publicationId) continue;
    const live = await db.get('shop-history', p.publicationId, c);
    if (!live || live.scopeId !== p.id)
      throw new BusinessError('SHOP_HISTORY', '找不到已发布配置 ' + p.id, 409);
    await add(live, true);
    lib.keys[p.id] = live.uiKey ?? 'F3';
    if (byScope.get(p.id)?.revision === live.revision) byScope.delete(p.id);
  }
  for (const d of byScope.values()) {
    lib.keys[d.scopeId] ??= d.uiKey ?? 'F3';
    await add(d, false);
  }
  return db.put('shop-library', lib, c);
}

export async function shopLibrary(db: Database, control: ControlService, op?: Operation) {
  return db.transaction(async (c) => {
    const maps = await db.list('instances', c);
    const targets = new Map(maps.map((m) => [playerScope(m), gameTarget(m)]));
    const groups = playerScopes(maps);
    const names = new Map(groups.map((g) => [g.id, g.name]));
    const lib = (await db.get('shop-library', 'index', c)) ?? (await migrate(db, c, names));
    for (const scope of Object.keys(lib.keys)) {
      if (!names.has(scope)) names.set(scope, scope.replace(/^(cluster|instance):/, ''));
    }
    const can = (scope: string, write = false) => {
      const target =
        targets.get(scope) ??
        (scope.startsWith('cluster:')
          ? { kind: 'cluster' as const, clusterId: scope.slice(8) }
          : { kind: 'map' as const, instanceId: scope.slice(9) });
      return allowed('shop.write', target) || (!write && allowed('shop.read', target));
    };
    const scopes = [...names]
      .filter(([id]) => can(id))
      .map(([id, name]) => ({
        id,
        name,
        maps: groups.find((g) => g.id === id)?.instanceIds.length ?? 0,
        editable: can(id, true),
        key: lib.keys[id] ?? ('F3' as const),
        fileId: lib.bindings[id],
      }));
    const bound = (id: string) => Object.keys(lib.bindings).filter((s) => lib.bindings[s] === id);
    const rights = (f: FileEntry) => {
      const ids = bound(f.id);
      const area = ids.length ? ids : f.anchor ? [f.anchor] : [];
      return {
        visible: area.some((s) => can(s)) || allowed('shop.write') || allowed('shop.read'),
        editable: area.length ? area.every((s) => can(s, true)) : allowed('shop.write'),
        shared: ids.length > 1,
      };
    };
    const content = async (id: string) =>
      (await db.get('shop-files', id, c))?.config ?? fail('配置版本不存在。');
    if (!op) {
      const result: ShopLibraryView = {
        revision: lib.revision,
        scopes,
        files: lib.files
          .filter((f) => rights(f).visible)
          .map((f) => ({
            id: f.id,
            name: f.name,
            versions: f.versions,
            editable: rights(f).editable,
            shared: rights(f).shared,
          })),
      };
      return result;
    }
    if ('download' in op) {
      if (!lib.files.some((f) => rights(f).visible && f.versions.some((v) => v.id === op.download)))
        return fail('无权访问该版本。');
      return content(op.download);
    }
    if (op.revision !== lib.revision) return fail('配置已变化，请刷新后重试。');
    const cmd = op.command;
    const writable = (s: string) => scopes.some((g) => g.id === s && g.editable);
    const publish = async (scope: string, config: Config) => {
      if (!writable(scope)) return fail('没有该互通组的商店管理权限。');
      const previous = await db.get('shop-drafts', scope, c);
      const revision = (previous?.revision ?? 0) + 1;
      const id = randomUUID();
      const draft = {
        id: scope,
        scopeId: scope,
        config,
        revision,
        publishedRevision: revision,
        uiKey: lib.keys[scope] ?? 'F3',
        updatedAt: new Date().toISOString(),
      };
      await db.put('shop-history', { ...draft, id, operationId: id }, c);
      await db.put('shop-drafts', draft, c);
      await db.put('shop-publications', { id: scope, publicationId: id }, c);
    };
    let file: FileEntry;
    if (cmd.action === 'create') {
      const anchor = cmd.scopes[0] ?? scopes.find((g) => g.editable)?.id;
      if (!anchor && !allowed('shop.write')) return fail('没有商店管理权限。');
      file = { id: randomUUID(), name: cmd.name, versions: [], anchor };
      lib.files.unshift(file);
    } else {
      const id = cmd.action === 'key' ? lib.bindings[cmd.scope] : cmd.id;
      file = lib.files.find((f) => f.id === id) ?? fail('找不到配置。');
      if (cmd.action === 'key' ? !writable(cmd.scope) : !rights(file).editable)
        return fail('没有编辑权限。');
    }
    if (cmd.action === 'create' || cmd.action === 'replace') {
      const safe = publicShopConfig(cmd.config);
      if (!['ShopItems', 'SellItems', 'Kits'].some((k) => Object.hasOwn(safe, k)))
        return fail('文件中没有商城条目分区。');
      const errors = validateShopConfig(safe);
      if (errors.length) return fail(errors.join('\n'));
      file.versions.unshift(await snapshot(db, c, classifyShop(safe), cmd.filename));
    }
    if (cmd.action === 'restore') {
      const v = file.versions.find((v) => v.id === cmd.version) ?? fail('版本不存在。');
      file.versions.unshift(await snapshot(db, c, await content(v.id), v.filename));
    }
    if (cmd.action === 'rename') file.name = cmd.name;
    if (cmd.action === 'delete') {
      if (bound(file.id).length) return fail('请先解除全部绑定。');
      for (const v of file.versions) await db.remove('shop-files', v.id, c);
      lib.files = lib.files.filter((f) => f !== file);
    }
    const changed = new Set<string>();
    if (cmd.action === 'bind' || cmd.action === 'create') {
      for (const s of bound(file.id))
        if (!cmd.scopes.includes(s)) {
          delete lib.bindings[s];
          changed.add(s);
        }
      for (const s of cmd.scopes) {
        if (!writable(s)) return fail('无法绑定此互通组。');
        if (lib.bindings[s] !== file.id) {
          lib.bindings[s] = file.id;
          lib.keys[s] ??= 'F3';
          changed.add(s);
        }
      }
      if (cmd.scopes.length) file.anchor = cmd.scopes[0];
    }
    if (cmd.action === 'key') {
      lib.keys[cmd.scope] = cmd.key;
      changed.add(cmd.scope);
    }
    if (cmd.action === 'replace' || cmd.action === 'restore')
      for (const s of bound(file.id)) changed.add(s);
    if (changed.size) {
      const config = await content(file.versions[0]!.id);
      for (const scope of changed)
        await publish(
          scope,
          lib.bindings[scope] ? config : { General: {}, ShopItems: {}, Kits: {}, SellItems: {} },
        );
    }
    ++lib.revision;
    await db.put('shop-library', lib, c);
    await control.audit(
      '商城配置 ' + cmd.action,
      file.id,
      file.name + ' ' + [...changed].join(', '),
      c,
    );
    return { revision: lib.revision };
  });
}
