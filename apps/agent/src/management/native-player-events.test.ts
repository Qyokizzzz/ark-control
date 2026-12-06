import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultPlayerCommandAliases, defaultPlayerSuicideSettings } from '@ark-control/common';
import type { AgentInstance } from '@ark-control/common';
import { nativePlayerRelays } from './native-player-events';
import { pluginDirectory } from './shop';

describe('native QQ command alias sync', () => {
  it.runIf(process.platform === 'win32')(
    'uses the local plugin to sync aliases and relay map tribes without a plugin report',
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

        const presence = {
          id: randomUUID(),
          at: new Date().toISOString(),
          stream: 'presence',
          player: { steamId: '76561198000000001', steamName: 'Steam', gameName: '角色' },
          tribe: { id: 123, name: '海岸部落' },
        };
        const outbox = join(dirname(commandsPath(map.id)), 'outbox', 'presence');
        const file = join(outbox, `${Date.now()}-${randomUUID()}.json`);
        await mkdir(outbox, { recursive: true });
        await writeFile(file, JSON.stringify([presence]));
        request.mockResolvedValue({ replies: [] });
        await qq.cycle([map]);
        expect(request).toHaveBeenCalledExactlyOnceWith('/qq-commands/batch', {
          instanceId: map.id,
          events: [presence],
        });
        await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        // Only remove the directory created by mkdtemp for this test.
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
