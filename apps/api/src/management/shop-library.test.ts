import { expect, it, vi } from 'vitest';
import { permissionMask } from '@ark-control/common';
import type { ShopFileCommand, ShopLibraryView, WorkspaceInfo } from '@ark-control/common';
import type { Database } from '@/infrastructure/database';
import type { ControlService } from '@/control';
import { workspaceContext } from '@/workspaces/context';
import { shopLibrary } from './shop-library';

vi.mock('@/infrastructure/config', () => ({ dataDir: '.' }));

function fixture() {
  const rows = new Map<string, Map<string, unknown>>();
  const table = (kind: string) => {
    if (!rows.has(kind)) rows.set(kind, new Map());
    return rows.get(kind)!;
  };
  const put = (kind: string, item: { id: string }) => {
    table(kind).set(item.id, structuredClone(item));
    return item;
  };
  const get = vi.fn((kind: string, id: string) => structuredClone(table(kind).get(id)));
  const db = {
    transaction: (f: () => unknown) => f(),
    list: (k: string) => structuredClone([...table(k).values()]),
    put,
    get,
    remove: (k: string, id: string) => table(k).delete(id),
  } as unknown as Database;
  const control = { audit: vi.fn() } as unknown as ControlService;
  const list = () => shopLibrary(db, control) as Promise<ShopLibraryView>;
  const edit = async (command: ShopFileCommand) =>
    shopLibrary(db, control, { revision: (await list()).revision, command });
  const active = (id: string) =>
    get('shop-history', (get('shop-publications', id) as { publicationId: string }).publicationId);
  for (const id of ['one', 'two']) table('instances').set(id, { id, clusterId: id, name: id });
  return { list, edit, active, table, get, db, control };
}
const owner = { workspaceId: 'test', workspace: { id: 'test', role: 'owner' } as WorkspaceInfo };
const one = 'cluster:one',
  two = 'cluster:two';
it('migrates live bindings once, preserves unpublished changes and reads only metadata afterwards', () =>
  workspaceContext.run(owner, async () => {
    const { list, table, get, active } = fixture();
    for (const id of [one, two]) {
      const config = { ShopItems: { apple: { Price: 10 } }, Kits: {}, SellItems: {} };
      const live = {
        scopeId: id,
        id: 'live' + id,
        config,
        revision: 1,
        uiKey: id === one ? 'F8' : undefined,
        updatedAt: '2026-01-01',
      };
      table('shop-history').set(live.id, live);
      table('shop-publications').set(id, { id, publicationId: live.id });
      table('shop-drafts').set(
        id,
        id === one ? { ...live, id, revision: 2, config: { ShopItems: {} } } : { ...live, id },
      );
    }
    const view = await list();
    expect(view.files).toHaveLength(3);
    expect(view.scopes.map((s) => s.key)).toEqual(['F8', 'F3']);
    expect(new Set(view.scopes.map((s) => s.fileId)).size).toBe(2);
    expect(active(one)).toMatchObject({ revision: 1 });
    expect(JSON.stringify(view)).not.toContain('apple');
    get.mockClear();
    expect(await list()).toEqual(view);
    expect(get.mock.calls).toEqual([['shop-library', 'index', undefined]]);
  }));
it('publishes shared content, isolates hotkeys, rolls back and unbinds without losing data', () =>
  workspaceContext.run(owner, async () => {
    const { list, edit, active, db, control } = fixture();
    const config = { ShopItems: {}, SellItems: {}, Kits: {}, General: { StackKits: true } };
    await edit({
      action: 'create',
      name: 'test',
      filename: 'test.json',
      config,
      scopes: [one, two],
    });
    const file = (await list()).files[0]!;
    const before = active(two);
    await edit({ action: 'key', scope: one, key: 'F9' });
    expect(active(two)).toEqual(before);
    expect(active(one)).toMatchObject({ uiKey: 'F9' });
    await edit({ action: 'replace', id: file.id, filename: 'v2.json', config: { ShopItems: {} } });
    expect(active(one)).toMatchObject({ uiKey: 'F9', config: { ShopItems: {} } });
    expect(active(two)).toMatchObject({ uiKey: 'F3' });
    await edit({ action: 'restore', id: file.id, version: file.versions[0]!.id });
    expect(active(two)).toMatchObject({ config });
    expect((await list()).files[0]?.versions).toHaveLength(3);
    await expect(edit({ action: 'delete', id: file.id })).rejects.toThrow('解除');
    await expect(
      shopLibrary(db, control, {
        revision: 1,
        command: { action: 'rename', id: file.id, name: 'stale' },
      }),
    ).rejects.toThrow('变化');
    await edit({ action: 'bind', id: file.id, scopes: [one] });
    expect(active(two)).toMatchObject({ config: { General: {} } });
    expect((await list()).scopes.find((s) => s.id === two)?.fileId).toBeUndefined();
    expect(active(one)).toMatchObject({ config });
    await edit({ action: 'bind', id: file.id, scopes: [] });
    await edit({ action: 'delete', id: file.id });
    expect((await list()).files).toHaveLength(0);
  }));

it('requires permission on all linked scopes for file changes but only one for a shortcut', () =>
  workspaceContext.run(owner, async () => {
    const { list, edit, active } = fixture();
    await edit({
      action: 'create',
      name: 'shared',
      filename: 'test.json',
      config: { ShopItems: {} },
      scopes: [one, two],
    });
    const file = (await list()).files[0]!;
    const before = active(two);
    const workspace = {
      id: 'test',
      role: 'member',
      grants: [{ scope: { kind: 'cluster', id: 'one' }, mask: permissionMask(['shop.write']) }],
    } as WorkspaceInfo;
    await workspaceContext.run({ workspaceId: 'test', workspace }, async () => {
      const view = await list();
      expect(view.scopes.map((s) => s.id)).toEqual([one]);
      expect(view.files[0]?.editable).toBe(false);
      await expect(
        edit({ action: 'replace', id: file.id, filename: 'other.json', config: { Kits: {} } }),
      ).rejects.toThrow('权限');
      await expect(edit({ action: 'key', scope: two, key: 'F6' })).rejects.toThrow('权限');
      await edit({ action: 'key', scope: one, key: 'F5' });
    });
    expect(active(one)).toMatchObject({ uiKey: 'F5' });
    expect(active(two)).toEqual(before);
  }));
