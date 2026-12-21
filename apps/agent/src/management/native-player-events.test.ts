import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  gamePlayerCommands,
  defaultPlayerCommandAliases,
  defaultPlayerSuicideSettings,
} from '@ark-control/common';
import type { AgentInstance } from '@ark-control/common';
import { nativePlayerRelays } from './native-player-events';
import { pluginDirectory } from './shop';

describe('native QQ command alias sync', () => {
  it.runIf(process.platform === 'win32')(
    'keeps maximum-length v2 replies under 4 KiB and removes them only after online confirmation',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'ark-inline-'));
      try {
        const instance = {
          id: randomUUID(),
          status: 'running',
          qqCommands: gamePlayerCommands(defaultPlayerCommandAliases, defaultPlayerSuicideSettings),
        } as unknown as AgentInstance;
        const dir = pluginDirectory(root, instance.id, 'ArkControlQqCommands');
        const inbox = join(
          root,
          'instances',
          instance.id,
          'ShooterGame',
          'Saved',
          'ArkControlQqCommands',
          'inbox',
        );
        await mkdir(dir, { recursive: true });
        await mkdir(inbox, { recursive: true });
        await writeFile(join(dir, 'PluginInfo.json'), JSON.stringify({ Version: 2 }));
        await writeFile(join(dir, 'ArkControlQqCommands.dll'), 'fixture');
        const msg = { id: randomUUID(), steamId: '76561198000000001', text: '金币'.repeat(500) };
        const file = join(inbox, msg.id + '.json');
        await writeFile(file, JSON.stringify(msg));
        const send = vi
          .fn()
          .mockResolvedValueOnce('ARK_CONTROL_QQ_COMMANDS_OFFLINE ' + msg.id)
          .mockResolvedValueOnce('ARK_CONTROL_QQ_COMMANDS_V1 ' + msg.id);
        const { qq } = nativePlayerRelays(root, { request: vi.fn() }, send);
        await qq.cycle([instance]);
        expect(send.mock.calls[0]?.[2]).toBe(
          [
            'ArkControl.QqReply',
            msg.id,
            msg.steamId,
            Buffer.from(msg.text).toString('base64'),
          ].join(' '),
        );
        expect(Buffer.byteLength(send.mock.calls[0]?.[2]) + 14).toBeLessThanOrEqual(4096);
        expect(await readFile(file, 'utf8')).toBe(JSON.stringify(msg));
        await qq.cycle([instance]);
        await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
  it.runIf(process.platform === 'win32')(
    'uses the local plugin to sync aliases and relay map tribes without a plugin report',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'ark-qq-alias-test-'));
      try {
        const map = {
          id: randomUUID(),
          name: '孤岛',
          status: 'stopped',
          qqCommands: gamePlayerCommands(defaultPlayerCommandAliases, defaultPlayerSuicideSettings),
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
        map.qqCommands = gamePlayerCommands(
          { ...defaultPlayerCommandAliases, lottery: ['抽奖', 'cj'] },
          { ...defaultPlayerSuicideSettings, enabled: true },
        );
        await qq.cycle([map]);
        expect(JSON.parse(await readFile(commandsPath(map.id), 'utf8'))).toEqual(map.qqCommands);
        expect(request).not.toHaveBeenCalled();

        const presence = {
          id: randomUUID(),
          at: new Date().toISOString(),
          stream: 'presence',
          player: { steamId: '76561198000000001', steamName: 'Steam', gameName: '角色' },
          character: { id: '437366667', level: 105 },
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

it.runIf(process.platform === 'win32')(
  'syncs protection without PlayerGuard and clears the last rule',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'ark-protection-'));
    try {
      const instance = {
        id: randomUUID(),
        tribeProtection: [{ tribe: 0, days: 31, enabled: true, start: 0, end: 86400 }],
      } as unknown as AgentInstance;
      const path = join(
        root,
        'instances',
        instance.id,
        'ShooterGame',
        'Saved',
        'ArkControlTribeProtection',
        'rules.json',
      );
      const { guard } = nativePlayerRelays(root, { request: vi.fn() });
      await guard.cycle([instance]);
      expect(await readFile(path, 'utf8')).toBe(JSON.stringify(instance.tribeProtection));
      instance.tribeProtection = [];
      await guard.cycle([instance]);
      expect(await readFile(path, 'utf8')).toBe('[]');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
