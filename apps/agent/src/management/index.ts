import type {
  AgentInstance,
  AgentManagementJob,
  AgentManagementTask,
  Json,
  ManagementTask,
  PlayerPresence,
} from '@ark-control/common';
import { ARKSHOP_WALLET_NOTICE_TTL_MS, QQ_PLAYER_LOGOUT_TTL_MS } from '@ark-control/common';
import { atomicJson, ensureSafeParent, inside, readJson } from '@/files';
import type { AgentClient } from '@/client';
import type { AgentConfig } from '@/config';
import { rcon } from '@/rcon';
import { pluginReply } from './arkshop-players';
import { ManagedFirewall } from './firewall';

import { readPlayerSnapshot } from './player-snapshot';
export { PlatformBridge } from './platform-bridge';

type Outcome = {
  status: 'succeeded' | 'failed' | 'uncertain';
  result: Record<string, Json>;
  error: string | null;
};
interface Journal {
  status: 'prepared' | 'mutating' | 'finished';
  outcome?: Outcome;
}
type Sender = (instance: AgentInstance, command: string, timeout?: number) => Promise<string>;
const sendDefault: Sender = (instance, command, timeout) =>
  rcon(instance.rconPort, instance.rconPassword, command, timeout);
const steamId64 = /^765\d{14}$/;
export function parsePlayerList(text: string) {
  if (!text.trim() || /No Players Connected/i.test(text)) return [];
  const lines = text.trim().split(/\r?\n/);
  const parsed = lines.map((line) => line.match(/^\s*\d+\.\s*(.+),\s*(765\d{14})\s*$/));
  if (parsed.some((match) => !match)) throw new Error('玩家列表格式未知，保留上次采样。');
  return parsed.map((match) => ({ steamId: match![2]!, name: match![1]!.slice(0, 120) }));
}
class Rejected extends Error {}
function expectSuccess(reply: string, pattern: RegExp) {
  if (
    /couldn.t|can.t|unable|not found|failed|error|invalid|not exist|doesn.t|no permissions|unknown command|wrong syntax|already permanently|not in timed group/i.test(
      reply,
    )
  )
    throw new Rejected(reply.slice(0, 600));
  if (pattern.test(reply.trim())) return;
  throw new Error(`插件未返回可识别的成功回执：${reply.trim().slice(0, 500) || '空响应'}`);
}
export class ManagementRuntime {
  private busy = false;
  private outcomes: Record<string, Outcome> | null = null;
  private lastSample = 0;
  constructor(
    private readonly config: AgentConfig,
    private readonly client: AgentClient,
    private readonly activeMaps: Set<string>,
    private readonly send: Sender = sendDefault,
  ) {}
  async runTask(task: AgentManagementJob): Promise<Outcome> {
    const path = inside(this.config.root, 'management-journal', `${task.id}.json`);
    const previous = await readJson<Journal | null>(path, null);
    if (previous?.status === 'finished' && previous.outcome) return previous.outcome;
    if (previous?.status === 'mutating')
      return {
        status: 'uncertain',
        result: {},
        error: '助手在操作后重启，禁止重复执行；请核实游戏中的结果。',
      };
    let mutating = false;
    const result: Record<string, Json> = {};
    const checkpoint = async () => {
      mutating = true;
      await atomicJson(path, { status: 'mutating' });
    };
    try {
      await atomicJson(path, { status: 'prepared' });
      await this.runMapTask(task, result, checkpoint);
      const outcome: Outcome = { status: 'succeeded', result, error: null };
      await this.remember(task.id, outcome);
      await atomicJson(path, { status: 'finished', outcome });
      return outcome;
    } catch (error) {
      const outcome: Outcome = {
        status: mutating && !(error instanceof Rejected) ? 'uncertain' : 'failed',
        result,
        error: error instanceof Error ? error.message.slice(0, 2000) : '用户管理操作失败。',
      };
      if (task.kind === 'wallet-notify' && result.retry === true) return outcome;
      await this.remember(task.id, outcome);
      await atomicJson(path, { status: 'finished', outcome });
      return outcome;
    }
  }
  private async runMapTask(
    task: AgentManagementTask,
    result: Record<string, Json>,
    checkpoint: () => Promise<void>,
  ) {
    const instance = task.instance;
    const ask = (command: string) => this.send(instance, command);
    const steam = task.steamId;
    if (!steam || !steamId64.test(steam)) throw new Rejected('玩家 SteamID64 无效。');
    if (task.kind === 'wallet-notify') {
      await this.notifyWallet(task, result);
    } else if (task.kind === 'logout') {
      const deadline = Date.parse(task.createdAt) + QQ_PLAYER_LOGOUT_TTL_MS;
      if (!Number.isFinite(deadline) || Date.now() >= deadline)
        throw new Rejected('下线请求已过期。');
      if (instance.status !== 'running' || instance.startedAt !== task.payload.serverStartedAt)
        throw new Rejected('地图已重启或停止，下线请求已结束。');
      await checkpoint();
      if (Date.now() >= deadline) throw new Rejected('下线请求已过期。');
      if (task.payload.shopOrderId)
        await ask(`ServerChatTo ${steam} 检测到连续异常商城交易，请重新登录游戏。`).catch(
          () => undefined,
        );
      await ask(`KickPlayer ${steam}`);
      const players = pluginReply(await ask('ListPlayers'));
      if (!players || parsePlayerList(players).some((player) => player.steamId === steam))
        throw new Error('无法确认玩家已断开，请查看游戏服状态。');
      result.disconnected = true;
    } else if (task.kind === 'ban' || task.kind === 'unban') {
      const targets: Record<string, Json> = {
        devices: { status: 'succeeded', message: '后台设备规则已更新，仅覆盖绑定的联机客户端' },
      };
      result.targets = targets;
      const ips = Array.isArray(task.payload.ips)
        ? task.payload.ips.filter((ip): ip is string => typeof ip === 'string')
        : [];
      let errors = false;
      for (const ip of ips) {
        try {
          await checkpoint();
          await this.firewall(task, ip);
          targets[ip] = { status: 'succeeded' };
        } catch (error) {
          targets[ip] = {
            status: 'failed',
            message: error instanceof Error ? error.message : '防火墙操作失败',
          };
          errors = true;
        }
      }
      await checkpoint();
      const reply = await ask(`${task.kind === 'ban' ? 'BanPlayer' : 'UnBanPlayer'} ${steam}`);
      result.reply = reply.slice(0, 2000);
      expectSuccess(reply, /success|banned|unbanned|ban.*removed|already.*ban/i);
      targets.steam = { status: 'succeeded' };
      if (task.kind === 'ban') await ask(`KickPlayer ${steam}`).catch(() => undefined);
      if (errors) throw new Error('部分 IP 规则未应用，请查看逐项结果并核实。');
    }
  }
  private async firewall(task: AgentManagementTask, address: string) {
    return new ManagedFirewall(this.config.root).apply(task, address);
  }
  async release(instanceId: string) {
    return new ManagedFirewall(this.config.root).release(instanceId);
  }
  private async remember(id: string, result: Outcome) {
    this.outcomes ??= await readJson<Record<string, Outcome>>(
      inside(this.config.root, 'management-outcomes.json'),
      {},
    );
    this.outcomes[id] = result;
    await atomicJson(inside(this.config.root, 'management-outcomes.json'), this.outcomes);
  }
  private async writeGameReceipt(task: ManagementTask, text: string) {
    const path = inside(
      this.config.root,
      'instances',
      task.instanceId,
      'ShooterGame',
      'Saved',
      'ArkControlQqCommands',
      'inbox',
      task.id + '.json',
    );
    await ensureSafeParent(this.config.root, path);
    await atomicJson(path, { id: task.id, steamId: task.steamId, text: text.slice(0, 1000) });
  }

  private async notifyWallet(task: AgentManagementTask, result: Record<string, Json>) {
    if (Date.parse(task.createdAt) + ARKSHOP_WALLET_NOTICE_TTL_MS <= Date.now())
      throw new Rejected('金币到账通知已过期。');
    if (typeof task.payload.text === 'string') {
      await this.writeGameReceipt(task, task.payload.text);
      result.textQueued = true;
    }
    if (!task.payload.refresh) return;
    const { balance, version } = task.payload;
    if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(version))
      throw new Rejected('平台余额通知无效。');
    const reply = await this.send(
      task.instance,
      'ArkShop.PlatformBalance ' + task.steamId + ' ' + balance + ' ' + version,
      2500,
    )
      .then(pluginReply)
      .catch(() => '');
    if (reply === 'ARKSHOP_PLATFORM_OK') return;
    result.retry = true;
    throw new Rejected('等待平台版 ArkShop 确认余额。');
  }

  private async flushOutcomes() {
    this.outcomes ??= await readJson<Record<string, Outcome>>(
      inside(this.config.root, 'management-outcomes.json'),
      {},
    );
    for (const [id, result] of Object.entries(this.outcomes)) {
      const task = await this.client.request<ManagementTask>(`/management/tasks/${id}/ack`, result);
      if (task?.payload?.replyInGame === true && task.steamId) {
        const text =
          task.status === 'succeeded' && typeof task.result?.message === 'string'
            ? task.result.message
            : (task.error ?? '金币活动已结算，请查看经济流水。');
        await this.writeGameReceipt(task, text).catch(() =>
          console.warn('金币结算已记账，游戏内回执写入失败。', task.id),
        );
      }
      delete this.outcomes[id];
      await atomicJson(inside(this.config.root, 'management-outcomes.json'), this.outcomes);
    }
  }
  async cycle(instances: AgentInstance[]) {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.flushOutcomes();
      for (const task of await this.client.request<AgentManagementJob[]>('/management/poll')) {
        if (this.activeMaps.has(task.instanceId)) continue;
        this.activeMaps.add(task.instanceId);
        let keepAlive: ReturnType<typeof setInterval> | undefined;
        try {
          await this.client.request(`/management/tasks/${task.id}/ack`, { status: 'executing' });
          keepAlive = setInterval(
            () =>
              void this.client
                .request(`/management/tasks/${task.id}/ack`, { status: 'executing' })
                .catch(() => undefined),
            15000,
          );
          const result = await this.runTask(task);
          await this.remember(task.id, result);
          await this.flushOutcomes();
        } finally {
          if (keepAlive) clearInterval(keepAlive);
          this.activeMaps.delete(task.instanceId);
        }
      }
      if (Date.now() - this.lastSample > 30000) {
        this.lastSample = Date.now();
        const samples: PlayerPresence[] = [];
        for (const instance of instances.filter(
          (item) => item.status === 'running' && !this.activeMaps.has(item.id),
        )) {
          try {
            const bridge = await readPlayerSnapshot(this.config.root, instance);
            samples.push(
              bridge ?? {
                instanceId: instance.id,
                sampledAt: new Date().toISOString(),
                source: 'rcon',
                players: parsePlayerList(await this.send(instance, 'ListPlayers')),
              },
            );
          } catch {
            /* Leave stale samples to expire instead of reporting a fake empty list. */
          }
        }
        if (samples.length) {
          await this.client.request('/management/presence', { samples });
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
