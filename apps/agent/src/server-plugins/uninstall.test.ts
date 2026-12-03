import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, unlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { AgentCommand } from '@ark-control/common';
import { PluginRuntime } from './index';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const absolute = resolve(root);
    if (
      dirname(absolute) !== resolve(tmpdir()) ||
      !absolute.startsWith(join(tmpdir(), 'ark-plugin-test-'))
    )
      throw new Error('拒绝清理非测试目录。');
    await rm(absolute, { recursive: true, force: true });
  }
});

const absent = (path: string) =>
  lstat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return true;
      throw error;
    },
  );
const writeDll = async (path: string) => {
  const header = Buffer.alloc(128);
  header.writeUInt16LE(0x5a4d);
  header.writeUInt32LE(64, 60);
  header.writeUInt32LE(0x4550, 64);
  header.writeUInt16LE(0x8664, 68);
  header.writeUInt16LE(0x2000, 86);
  await writeFile(path, header);
};

it.runIf(process.platform === 'win32')(
  'backs up only the selected map plugin and checks installed dependencies',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'ark-plugin-test-'));
    roots.push(root);
    const mapIds = [randomUUID(), randomUUID()];
    const bins = mapIds.map((id) =>
      join(root, 'instances', id, 'ShooterGame', 'Binaries', 'Win64'),
    );
    const paths = bins.map((bin) => join(bin, 'ArkApi', 'Plugins', 'ImprovedCommands'));
    for (const path of paths) {
      await mkdir(path, { recursive: true });
      await writeDll(join(path, 'ImprovedCommands.dll'));
      await writeFile(
        join(path, 'PluginInfo.json'),
        '{"FullName":"Improved Commands","Dependencies":[]}',
      );
      await writeFile(join(path, 'Config.json'), '{"CustomPrice":123}');
    }
    const extra = join(bins[0]!, 'ArkApi', 'Plugins', 'Extra');
    await mkdir(extra);
    await writeDll(join(extra, 'Extra.dll.ArkApi'));
    await writeFile(join(extra, 'PluginInfo.json'), '{"Dependencies":["ImprovedCommands"]}');

    const command = {
      id: randomUUID(),
      kind: 'uninstall-plugin',
      instance: { id: mapIds[0]!, branch: 'public' },
      payload: { branch: 'public', pluginId: 'improved-commands' },
    } as unknown as AgentCommand;
    const runtime = new PluginRuntime(root, {
      downloadPlugin: async () => {
        throw new Error('uninstall must not download a package');
      },
    });
    const signal = new AbortController().signal;
    await expect(runtime.uninstall(command, signal, () => {})).rejects.toThrow('依赖它的');
    expect(await absent(paths[0]!)).toBe(false);
    await unlink(join(extra, 'Extra.dll.ArkApi'));

    const result = await runtime.uninstall(command, signal, () => {});
    expect(result.plugins.installed).not.toContain('improved-commands');
    expect(result.plugins.pid).toBeNull();
    expect(result.backupPath).toBeTruthy();
    expect(await readFile(join(result.backupPath!, 'Config.json'), 'utf8')).toBe(
      '{"CustomPrice":123}',
    );
    expect(await absent(paths[0]!)).toBe(true);
    expect(await absent(join(paths[1]!, 'ImprovedCommands.dll'))).toBe(false);
    expect((await runtime.uninstall(command, signal, () => {})).backupPath).toBe(result.backupPath);
  },
  30000,
);
