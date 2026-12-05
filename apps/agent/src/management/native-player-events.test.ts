import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultPlayerCommandAliases, defaultPlayerSuicideSettings } from '@ark-control/common';
import type { AgentInstance } from '@ark-control/common';
import { nativePlayerRelays } from './native-player-events';
import { pluginDirectory } from './shop';

describe('native QQ command alias sync', () => {
  it.runIf(process.platform === 'win32')(
    'uses the local plugin and replaces aliases without a plugin report',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'ark-qq-alias-test-'));
      try {
        const map = {
          id: randomUUID(),
          name: '孤岛',
          status: 'stopped',
          qqCommands: defaultPlayerCommandAliases,
        } as unknown as AgentInstance;
        const other = { ...map, id: randomUUID() };
        const directory = pluginDirectory(root, map.id, 'ArkControlQqCommands');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'ArkControlQqCommands.dll'), 'test fixture');
        const request = vi.fn();
        const { qq } = nativePlayerRelays(root, { request });
        const commandsPath = (id: string) =>
          join(
            root,
            'instances',
            id,
            'ShooterGame',
            'Saved',
            'ArkControlQqCommands',
            'commands.json',
          );
        await qq.cycle([map, other]);
        expect(JSON.parse(await readFile(commandsPath(map.id), 'utf8')).lottery).toEqual(['/抽奖']);
        await expect(readFile(commandsPath(other.id))).rejects.toMatchObject({ code: 'ENOENT' });
        map.qqCommands = {
          ...defaultPlayerCommandAliases,
          lottery: ['/抽奖', '/cj'],
          logout: ['/dc'],
          suicide: { ...defaultPlayerSuicideSettings, enabled: true, shopMode: 'arkshop' },
        };
        await qq.cycle([map]);
        expect(JSON.parse(await readFile(commandsPath(map.id), 'utf8'))).toEqual(map.qqCommands);
        expect(request).not.toHaveBeenCalled();
      } finally {
        // Only remove the directory created by mkdtemp for this test.
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
