import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gameConfigSchema } from '@ark-control/common';
import * as program from '@/program';
import { prepareWorkshopMods } from './workshop';

const modId = '2693727499';
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const name = relative(resolve(tmpdir()), resolve(root));
    if (isAbsolute(name) || name.includes('..') || !name.startsWith('ark-workshop-test-'))
      throw new Error('拒绝清理非测试目录。');
    await rm(resolve(root), { recursive: true, force: true });
  }
});

function number(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
}

function long(value: number | string) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes;
}

function string(value: string, wide = false) {
  const bytes = Buffer.from(value + '\0', wide ? 'utf16le' : 'utf8');
  return Buffer.concat([number(wide ? -bytes.length / 2 : bytes.length), bytes]);
}

function packedFile(bytes: Buffer) {
  const chunkSize = 128 * 1024;
  const blocks = [bytes.subarray(0, chunkSize), bytes.subarray(chunkSize)];
  const compressed = blocks.map((block) => deflateSync(block));
  return Buffer.concat([
    long(0x9e2a83c1),
    long(0x9e2a83c1), // Legacy marker for 128 KiB blocks.
    long(compressed.reduce((size, block) => size + block.length, 0)),
    long(bytes.length),
    ...compressed.flatMap((block, index) => [long(block.length), long(blocks[index]!.length)]),
    ...compressed,
  ]);
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ark-workshop-test-'));
  roots.push(root);
  const instance = {
    id: '6da9e955-4d8e-47c1-9771-89d1256c139e',
    config: gameConfigSchema.parse({ modIds: [modId] }),
  };
  const mods = join(root, 'instances', instance.id, 'ShooterGame', 'Content', 'Mods');
  const steam = join(root, 'tools', 'steamcmd');
  const cache = join(steam, 'steamapps', 'workshop', 'content', '346110', modId);
  const windows = join(cache, 'WindowsNoEditor', 'Assets');
  const linux = join(cache, 'LinuxNoEditor', 'Assets');
  await mkdir(windows, { recursive: true });
  await mkdir(linux, { recursive: true });
  await writeFile(join(steam, process.platform === 'win32' ? 'steamcmd.exe' : 'steamcmd.sh'), '');
  const maps = Buffer.concat([number(1), string('测试地图', true)]);
  const metadata = Buffer.concat([number(1), string('ModType'), string('1')]);
  await writeFile(join(cache, 'mod.info'), Buffer.concat([string('Fixture'), maps]));
  await writeFile(join(cache, 'modmeta.info'), metadata);
  const asset = Buffer.concat([Buffer.alloc(128 * 1024, 65), Buffer.from('last block')]);
  const packed = join(windows, 'PrimalGameData.uasset.z');
  await writeFile(packed, packedFile(asset));
  await writeFile(packed + '.uncompressed_size', String(asset.length));
  await writeFile(join(windows, 'Shop.umap'), 'map data');
  await writeFile(join(linux, 'Shop.umap'), 'other cook');
  const download = vi
    .spyOn(program, 'runSteamCmd')
    .mockImplementation(async (_executable, _args, _report, _signal, options) => {
      options?.onOutput?.('Success. Down');
      options?.onOutput?.(`loaded item ${modId} to Workshop cache\n`);
    });
  return { root, instance, mods, asset, packed, maps, metadata, download };
}

describe('ASE Workshop installation', () => {
  it('downloads once for 12 maps on a host and refreshes the next batch', async () => {
    const { root, instance, mods, download } = await fixture();
    const completedBatches = new Map<string, string>();
    let lock = Promise.resolve();
    const withSteamLock = (work: () => Promise<void>) => (lock = lock.then(work));
    const maps = Array.from({ length: 12 }, (_, i) => ({ ...instance, id: instance.id + i }));
    const run = (batchId: string) =>
      Promise.all(
        maps.map((map) =>
          prepareWorkshopMods(root, map, () => undefined, {
            update: true,
            completedBatches,
            batchId,
            withSteamLock,
          }),
        ),
      );
    await run('first');
    expect(download).toHaveBeenCalledOnce();
    for (const map of maps) {
      const dir = mods.replace(instance.id, map.id);
      expect(await readFile(join(dir, modId, 'Assets', 'Shop.umap'), 'utf8')).toBe('map data');
      expect((await readFile(join(dir, modId + '.mod'))).length).toBeGreaterThan(0);
    }
    await prepareWorkshopMods(root, maps[0]!, () => undefined, {
      update: true,
      completedBatches,
      batchId: 'next',
      withSteamLock,
    });
    expect(download).toHaveBeenCalledTimes(2);
  }, 30000);

  it('does not reuse failed downloads within the batch', async () => {
    const { root, instance, download } = await fixture();
    const options = { update: true, batchId: 'start', completedBatches: new Map<string, string>() };
    download.mockRejectedValueOnce(new Error('failed'));
    await expect(prepareWorkshopMods(root, instance, () => undefined, options)).rejects.toThrow();
    await prepareWorkshopMods(root, instance, () => undefined, options);
    expect(download).toHaveBeenCalledTimes(2);
  });
  it('installs missing mod assets and their descriptor before starting, then reuses them', async () => {
    const { root, instance, mods, asset, maps, metadata, download } = await fixture();
    const withSteamLock = vi.fn((work: () => Promise<void>) => work());
    await prepareWorkshopMods(root, instance, () => undefined, { update: false, withSteamLock });
    expect(withSteamLock).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
    expect(download.mock.calls[0]?.[1]).toEqual([
      '+login',
      'anonymous',
      '+workshop_download_item',
      '346110',
      modId,
      'validate',
      '+quit',
    ]);
    const directory = join(mods, modId, 'Assets');
    expect(await readdir(directory)).toEqual(['PrimalGameData.uasset', 'Shop.umap']);
    expect(await readFile(join(directory, 'PrimalGameData.uasset'))).toEqual(asset);
    expect(await readFile(join(directory, 'Shop.umap'), 'utf8')).toBe('map data');
    const descriptor = Buffer.concat([
      long(modId),
      number(0),
      string(`../../../ShooterGame/Content/Mods/${modId}`),
      maps,
      Buffer.from([0x33, 0xff, 0x22, 0xff]),
      number(2),
      Buffer.from([1]),
      metadata,
    ]);
    expect(await readFile(join(mods, `${modId}.mod`))).toEqual(descriptor);
    await expect(readdir(join(root, 'maps'))).rejects.toMatchObject({ code: 'ENOENT' });
    download.mockClear();
    withSteamLock.mockClear();
    await prepareWorkshopMods(root, instance, () => undefined, { update: false, withSteamLock });
    expect(withSteamLock).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    for (const count of [1, 2]) {
      await prepareWorkshopMods(root, instance, () => undefined, { update: true, withSteamLock });
      expect(withSteamLock).toHaveBeenCalledTimes(count);
      expect(download).toHaveBeenCalledTimes(count);
    }
  });

  it('preserves the previous installation if a Workshop update has a corrupt archive', async () => {
    const { root, instance, mods, asset, packed, download } = await fixture();
    await prepareWorkshopMods(root, instance, () => undefined, { update: true });
    const installedDescriptor = join(mods, `${modId}.mod`);
    const before = await readFile(installedDescriptor);
    await writeFile(packed, 'truncated');
    await expect(
      prepareWorkshopMods(root, instance, () => undefined, { update: true }),
    ).rejects.toThrow(/2693727499.*压缩文件/);
    expect(download).toHaveBeenCalledTimes(2);
    expect(await readFile(installedDescriptor)).toEqual(before);
    expect(await readFile(join(mods, modId, 'Assets', 'PrimalGameData.uasset'))).toEqual(asset);
    expect(await readdir(mods)).toEqual([modId, `${modId}.mod`]);
    expect((await readdir(root)).some((name) => name.startsWith('.workshop-'))).toBe(false);
  });

  it('does not treat a SteamCMD Workshop error as a successful download of cached files', async () => {
    const { root, instance, mods, download } = await fixture();
    download.mockImplementationOnce(async (_executable, _args, _report, _signal, options) => {
      options?.onOutput?.(`ERROR! Download item ${modId} failed (Timeout).\n`);
    });
    await expect(
      prepareWorkshopMods(root, instance, () => undefined, { update: false }),
    ).rejects.toThrow('failed (Timeout)');
    expect(await readdir(mods)).toEqual([]);
  });
});
