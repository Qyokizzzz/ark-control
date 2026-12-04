import { lstat, readdir, readFile, rename, unlink } from 'node:fs/promises';
import {
  guardBatchSchema,
  PLAYER_GUARD_PLUGIN,
  playerGuardReplyCommand,
} from '@ark-control/common';
import type { AgentInstance } from '@ark-control/common';
import { z } from 'zod';
import type { AgentClient } from '@/client';
import { atomicJson, ensureSafeParent, inside } from '@/files';
import { rcon } from '@/rcon';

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
const streamOrder = ['commands', 'presence', 'anomalies', 'ballistics'] as const;
const ack = 'ARK_CONTROL_PLAYER_GUARD_V1';
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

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

export class PlayerGuardRuntime {
  private busy = false;
  constructor(
    private readonly root: string,
    private readonly client: Pick<AgentClient, 'request'>,
    private readonly send = rcon,
  ) {}

  private async importFile(
    instance: AgentInstance,
    path: string,
    inbox: string,
    stream: (typeof streamOrder)[number],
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
    const parsed = guardBatchSchema.safeParse({ instanceId: instance.id, events });
    if (!parsed.success || parsed.data.events.some((event) => event.stream !== stream)) {
      await rename(path, path + '.invalid');
      console.warn('反作弊发现格式无效的本地记录，已保留供排查。');
      return;
    }
    const response = replyResponse.parse(
      await this.client.request('/player-guard/batch', parsed.data),
    );
    const expected = new Map(
      parsed.data.events
        .filter((event) => event.stream === 'commands')
        .map((entry) => [entry.id, entry.player.steamId]),
    );
    for (const reply of response.replies) {
      if (expected.get(reply.id) !== reply.steamId)
        throw new Error('反作弊指令回执与原请求不匹配。');
      expected.delete(reply.id);
    }
    if (expected.size) throw new Error('反作弊指令回执不完整。');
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
    streams: readonly (typeof streamOrder)[number][],
  ) {
    for (const stream of streams) {
      const directory = inside(folder, 'outbox', stream);
      for (const name of (await files(directory, spoolName)).slice(
        0,
        stream === 'commands' ? 4 : 8,
      ))
        await this.importFile(instance, inside(directory, name), inbox, stream);
    }
  }

  private async deliver(instance: AgentInstance, inbox: string) {
    if (instance.status !== 'running') return;
    const replies = (await files(inbox, replyName)).slice(0, 8);
    for (const name of replies) {
      const path = inside(inbox, name);
      await ensureSafeParent(this.root, path);
      if (Date.now() - (await lstat(path)).mtimeMs > 10 * 60000) {
        await unlink(path);
        continue;
      }
      const id = name.slice(0, -'.json'.length);
      const response = ack + ' ' + id;
      const result = await this.send(
        instance.rconPort,
        instance.rconPassword,
        playerGuardReplyCommand + ' ' + id,
        2500,
        (text) => text.trim() === response,
      ).catch(() => '');
      if (result.trim() !== response) break;
    }
  }

  private async map(instance: AgentInstance) {
    const folder = inside(
      this.root,
      'instances',
      instance.id,
      'ShooterGame',
      'Saved',
      'ArkControlPlayerGuard',
    );
    const inbox = inside(folder, 'inbox');
    const [commands, ...remaining] = streamOrder;
    await this.upload(instance, folder, inbox, [commands]);
    await this.deliver(instance, inbox);
    await this.upload(instance, folder, inbox, remaining);
  }

  async cycle(instances: AgentInstance[]) {
    if (this.busy || process.platform !== 'win32') return;
    this.busy = true;
    try {
      const maps = instances.filter((map) => map.plugins?.installed.includes(PLAYER_GUARD_PLUGIN));
      for (let offset = 0; offset < maps.length; offset += 3) {
        await Promise.all(
          maps.slice(offset, offset + 3).map((map) =>
            this.map(map).catch((error) => {
              if (!missing(error)) console.warn('反作弊记录同步暂未完成', map.id);
            }),
          ),
        );
      }
    } finally {
      this.busy = false;
    }
  }
}
