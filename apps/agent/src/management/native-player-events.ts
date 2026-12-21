import { lstat, readdir, readFile, rename, unlink } from 'node:fs/promises';
import {
  TRIBE_PROTECTION_PLUGIN,
  guardBatchSchema,
  PLAYER_GUARD_PLUGIN,
  QQ_COMMANDS_PLUGIN,
  qqCommandsReplyCommand,
  qqCommandsReplyTag,
  qqPlayerBatchSchema,
  serverPlugins,
} from '@ark-control/common';
import type { AgentInstance, ServerPluginId } from '@ark-control/common';
import { z } from 'zod';
import type { AgentClient } from '@/client';
import { atomicJson, ensureSafeParent, inside } from '@/files';
import { rcon } from '@/rcon';
import { combinedPlayerGuard } from '../server-plugins/player-guard-compat';
import { pluginDirectory } from './shop';
import { supportsBackgroundIO } from './plugin-protocol';

const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const spoolName = new RegExp(`^\\d{13}-${uuid}\\.json$`);
const replyName = new RegExp(`^${uuid}\\.json$`);
const replyResponse = z.object({
  replies: z
    .array(
      z.object({
        id: z.uuid(),
        steamId: z.string().regex(/^765\d{14}$/),
        text: z.string().min(1).max(1000),
      }),
    )
    .max(128),
});
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
type Event = { stream: string; id: string; player: { steamId: string | null } };
type Source = {
  plugin: ServerPluginId;
  folder: string;
  streams: readonly string[];
  path: string;
  schema: z.ZodType<{ instanceId: string; events: Event[] }>;
  reply?: { command: string; tag: string };
  legacy?: boolean;
};

const guardSource: Source = {
  plugin: PLAYER_GUARD_PLUGIN,
  folder: 'ArkControlPlayerGuard',
  streams: ['anomalies', 'ballistics'],
  path: '/player-guard/batch',
  schema: guardBatchSchema,
};
const qqSource: Source = {
  plugin: QQ_COMMANDS_PLUGIN,
  folder: 'ArkControlQqCommands',
  streams: ['commands', 'presence'],
  path: '/qq-commands/batch',
  schema: qqPlayerBatchSchema,
  reply: { command: qqCommandsReplyCommand, tag: qqCommandsReplyTag },
};
const combinedSource: Source = {
  ...qqSource,
  plugin: PLAYER_GUARD_PLUGIN,
  folder: 'ArkControlPlayerGuard',
  reply: { command: 'ArkControl.GuardReply', tag: 'ARK_CONTROL_PLAYER_GUARD_V1' },
  legacy: true,
};

async function files(directory: string, filter: RegExp) {
  try {
    return (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && filter.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

class NativePlayerEventsRuntime {
  private busy = false;
  constructor(
    private readonly root: string,
    private readonly client: Pick<AgentClient, 'request'>,
    private readonly sources: readonly Source[],
    private readonly send = rcon,
  ) {}

  private async importFile(
    instance: AgentInstance,
    path: string,
    inbox: string,
    stream: string,
    source: Source,
  ) {
    await ensureSafeParent(this.root, path);
    const file = await lstat(path);
    if (!file.isFile()) return;
    const raw = file.size <= 1024 * 1024 ? await readFile(path, 'utf8') : '';
    const events: unknown = (() => {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return undefined;
      }
    })();
    const parsed = source.schema.safeParse({ instanceId: instance.id, events });
    if (!parsed.success || parsed.data.events.some((event) => event.stream !== stream)) {
      await rename(path, path + '.invalid');
      console.warn('发现格式无效的插件记录，已保留供排查。', source.folder);
      return;
    }
    const result = await this.client.request(source.path, parsed.data);
    if (!source.reply) {
      await unlink(path);
      return;
    }
    const response = replyResponse.parse(result);
    const expected = new Map(
      parsed.data.events
        .filter((event) => event.stream === 'commands')
        .map((entry) => [entry.id, entry.player.steamId]),
    );
    for (const reply of response.replies) {
      if (expected.get(reply.id) !== reply.steamId) throw new Error('群指令回执与原请求不匹配。');
      expected.delete(reply.id);
    }
    if (expected.size) throw new Error('群指令回执不完整。');
    for (const reply of response.replies) {
      const target = inside(inbox, reply.id + '.json');
      await ensureSafeParent(this.root, target);
      await atomicJson(target, reply);
    }
    await unlink(path);
  }

  private async upload(
    instance: AgentInstance,
    folder: string,
    inbox: string,
    streams: readonly string[],
    source: Source,
  ) {
    for (const stream of streams) {
      const directory = inside(folder, 'outbox', stream);
      for (const name of (await files(directory, spoolName)).slice(
        0,
        stream === 'commands' ? 4 : 8,
      ))
        await this.importFile(instance, inside(directory, name), inbox, stream, source);
    }
  }

  private async deliver(
    instance: AgentInstance,
    inbox: string,
    reply: NonNullable<Source['reply']>,
  ) {
    if (instance.status !== 'running') return;
    const replies = (await files(inbox, replyName)).slice(0, 8);
    const inline =
      replies.length > 0 &&
      reply.command === qqCommandsReplyCommand &&
      (await supportsBackgroundIO(this.root, instance.id, QQ_COMMANDS_PLUGIN));
    for (const name of replies) {
      const path = inside(inbox, name);
      await ensureSafeParent(this.root, path);
      const info = await lstat(path);
      if (Date.now() - info.mtimeMs > 10 * 60000) {
        await unlink(path);
        continue;
      }
      const id = name.slice(0, -'.json'.length);
      const response = reply.tag + ' ' + id;
      const offline = 'ARK_CONTROL_QQ_COMMANDS_OFFLINE ' + id;
      let command = reply.command + ' ' + id;
      let body: string | undefined;
      if (inline) {
        if (!info.isFile() || info.nlink !== 1 || info.size > 8192) continue;
        const contents = await readFile(path, 'utf8');
        let raw: unknown;
        try {
          raw = JSON.parse(contents);
        } catch {
          continue;
        }
        const parsed = replyResponse.shape.replies.element.safeParse(raw);
        if (!parsed.success || parsed.data.id !== id) continue;
        // Up to 1000 UTF-16 code units means at most 3000 UTF-8 bytes.
        // Base64 keeps even the longest accepted reply inside a 4096-byte RCON frame.
        const encoded = Buffer.from(parsed.data.text, 'utf8').toString('base64');
        command += ' ' + parsed.data.steamId + ' ' + encoded;
        body = contents;
      }
      const result = await this.send(
        instance.rconPort,
        instance.rconPassword,
        command,
        2500,
        (text) => text.trim() === response || (body !== undefined && text.trim() === offline),
      ).catch(() => '');
      if (body !== undefined && result.trim() === offline) continue;
      if (result.trim() !== response) break;
      if (body !== undefined && (await readFile(path, 'utf8')) === body) await unlink(path);
    }
  }

  private async map(instance: AgentInstance) {
    if (this.sources.includes(guardSource) && instance.tribeProtection) {
      const path = inside(
        this.root,
        'instances',
        instance.id,
        'ShooterGame',
        'Saved',
        serverPlugins[TRIBE_PROTECTION_PLUGIN].folder,
        'rules.json',
      );
      try {
        await ensureSafeParent(this.root, path);
        const file = await lstat(path).catch((error: unknown) => {
          if (!missing(error)) throw error;
          return null;
        });
        if (file && !file.isFile()) throw new Error('保护规则配置路径无效。');
        if (
          !file ||
          file.size > 65536 ||
          (await readFile(path, 'utf8')) !== JSON.stringify(instance.tribeProtection)
        )
          await atomicJson(path, instance.tribeProtection);
      } catch {
        console.warn('部落保护规则尚未同步到地图。', instance.id);
      }
    }
    let source = this.sources.find(({ plugin }) => instance.plugins?.installed.includes(plugin));
    if (this.sources.includes(qqSource) && source !== qqSource && instance.qqCommands) {
      const { folder, dll } = serverPlugins[QQ_COMMANDS_PLUGIN];
      const local = await lstat(inside(pluginDirectory(this.root, instance.id, folder), dll)).catch(
        (error) => {
          if (!missing(error)) throw error;
          return null;
        },
      );
      if (local?.isFile()) source = qqSource;
    }
    if (!source) return;
    if (
      source.legacy &&
      !(await combinedPlayerGuard(
        inside(this.root, 'instances', instance.id, 'ShooterGame', 'Binaries', 'Win64'),
      ))
    )
      return;
    const folder = inside(
      this.root,
      'instances',
      instance.id,
      'ShooterGame',
      'Saved',
      source.folder,
    );
    const inbox = inside(folder, 'inbox');
    if (!source.reply) {
      if (source === guardSource && instance.guardBuildingZones) {
        const path = inside(folder, 'building-zones.json');
        try {
          await ensureSafeParent(this.root, path);
          const file = await lstat(path).catch((error: unknown) => {
            if (!missing(error)) throw error;
            return null;
          });
          if (file && !file.isFile()) throw new Error('禁建区域配置路径无效。');
          const current = file && file.size <= 65536 ? await readFile(path, 'utf8') : '';
          if (current !== JSON.stringify(instance.guardBuildingZones))
            await atomicJson(path, instance.guardBuildingZones);
        } catch {
          console.warn('禁建区域尚未同步到地图。', instance.id);
        }
      }
      await this.upload(instance, folder, inbox, source.streams, source);
      return;
    }
    if (source === qqSource && instance.qqCommands) {
      try {
        const path = inside(folder, 'commands.json');
        await ensureSafeParent(this.root, path);
        const current = await lstat(path).catch((error) => {
          if (!missing(error)) throw error;
          return null;
        });
        if (current && !current.isFile()) throw new Error('指令配置路径不是普通文件。');
        const same =
          current &&
          current.size <= 16384 &&
          (await readFile(path, 'utf8')) === JSON.stringify(instance.qqCommands);
        if (!same) await atomicJson(path, instance.qqCommands);
      } catch (error) {
        console.warn(
          '游戏指令配置同步暂未完成',
          instance.name,
          error instanceof Error ? error.message : '写入失败',
        );
      }
    }
    await this.upload(instance, folder, inbox, ['commands'], source);
    await this.deliver(instance, inbox, source.reply);
    await this.upload(instance, folder, inbox, ['presence'], source);
  }

  async cycle(instances: AgentInstance[]) {
    if (this.busy || process.platform !== 'win32') return;
    this.busy = true;
    try {
      const maps = instances.filter(
        (map) =>
          (map.tribeProtection && this.sources.includes(guardSource)) ||
          (map.qqCommands && this.sources.includes(qqSource)) ||
          this.sources.some(({ plugin }) => map.plugins?.installed.includes(plugin)),
      );
      for (let offset = 0; offset < maps.length; offset += 3) {
        await Promise.all(
          maps.slice(offset, offset + 3).map((map) =>
            this.map(map).catch((error) => {
              if (!missing(error))
                console.warn(this.sources[0]?.folder, '插件记录同步暂未完成', map.id);
            }),
          ),
        );
      }
    } finally {
      this.busy = false;
    }
  }
}

export const nativePlayerRelays = (
  root: string,
  client: Pick<AgentClient, 'request'>,
  send = rcon,
) => ({
  guard: new NativePlayerEventsRuntime(root, client, [guardSource], send),
  qq: new NativePlayerEventsRuntime(root, client, [qqSource, combinedSource], send),
});
