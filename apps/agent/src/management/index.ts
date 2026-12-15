import { createHash } from 'node:crypto';
import { stat, open } from 'node:fs/promises';
import type {
  AgentInstance,
  AgentManagementJob,
  AgentManagementTask,
  GameCommerceEvent,
  Json,
  ManagementTask,
  InstanceReport,
  PlayerPresence,
} from '@ark-control/common';
import {
  arkShopUiKeySchema,
  ARKSHOP_WALLET_NOTICE_TTL_MS,
  isArkShopDatabaseTask,
  coinActivitySchema,
  CoinActivityRejected,
  maxCoinChange,
  playerScope,
  QQ_COMMANDS_PLUGIN,
  QQ_PLAYER_LOGOUT_TTL_MS,
  settleCoinChange,
} from '@ark-control/common';
import { atomicJson, ensureSafeParent, filesBelow, inside, readJson } from '@/files';
import type { AgentClient } from '@/client';
import type { AgentConfig } from '@/config';
import { rcon } from '@/rcon';
import {
  activePermissionGroups,
  arkShopTimedPoints,
  parsePlayerPermissions,
  parsePoints,
  pluginReply,
} from './arkshop-players';
import { pluginDirectory, publishShop, readShop } from './shop';
import {
  ArkShopAccountError,
  inspectArkShopWallet,
  readArkShopBalance,
  readArkShopBalances,
  readArkShopCoinConfiguration,
  readArkShopWallet,
  settleArkShopCoins,
  settleArkShopCoinTransfer,
} from './arkshop-coins';
import { ManagedFirewall } from './firewall';
import { supportsBackgroundIO } from './plugin-protocol';
import { readVipReadback } from './vip-readback';
import type { Wallet } from './arkshop-coins';
import { readArkShopPermissions, readWalletPermissions } from './arkshop-permissions';
import {
  captureGroupWallet,
  groupMysqlConnection,
  groupWalletConnection,
  walletForMap,
  withWalletConnection,
} from './arkshop-ledgers';

import { readPlayerSnapshot } from './player-snapshot';
export { IndependentShopBridge, checkIndependentShop } from './independent-shop';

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
  private balanceCursor = 0;
  private readonly busyMaps = new Map<string, { pid: number; until: number }>();

  // Only the optional background RCON balance lookup can be deferred.
  // Manual commands, grants, economy mutations and presence are unaffected.
  observePerformance(reports: Pick<InstanceReport, 'id' | 'pid' | 'performance'>[]) {
    this.busyMaps.clear();
    const now = Date.now();
    for (const report of reports) {
      const sample = report.performance?.at(-1);
      if (
        !sample ||
        sample.pid !== report.pid ||
        sample.sampledAtMs > now ||
        now - sample.sampledAtMs >= 10000
      )
        continue;
      const work = sample.turretWork;
      if (
        (work && (work.totalMs >= sample.windowMs * 0.1 || work.busyFrames >= 3)) ||
        ((sample.threadCpuPercent ?? 0) >= 90 && (sample.slowFrames > 0 || sample.p95Ms >= 50))
      ) {
        this.busyMaps.set(report.id, { pid: sample.pid, until: sample.sampledAtMs + 10000 });
      }
    }
  }
  private readonly cursors: Record<string, { offset: number; birth: number; remainder: string }> =
    {};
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
      if ('walletOnly' in task) {
        await withWalletConnection(this.config.root, async () => {
          if (task.kind === 'wallet-bind') {
            result.wallet = await captureGroupWallet(this.config.root, this.config.hostId, task);
            const mysql = await groupMysqlConnection(
              this.config.root,
              this.config.hostId,
              task.scopeId,
            );
            if (mysql) result.sharedMysql = mysql;
            return;
          }
          const profile = await groupWalletConnection(
            this.config.root,
            this.config.hostId,
            task.scopeId,
            task.payload.walletSignature,
          );
          await this.settleWalletTask(
            task,
            profile.wallet,
            (id) => readWalletPermissions(this.config.root, profile.permissions, id),
            result,
            checkpoint,
          );
        });
      } else await this.runMapTask(task, result, checkpoint);
      const outcome: Outcome = { status: 'succeeded', result, error: null };
      await this.remember(task.id, outcome);
      await atomicJson(path, { status: 'finished', outcome });
      return outcome;
    } catch (error) {
      const outcome: Outcome = {
        status:
          mutating && !(error instanceof Rejected || error instanceof CoinActivityRejected)
            ? 'uncertain'
            : 'failed',
        result,
        error: error instanceof Error ? error.message.slice(0, 2000) : '用户管理操作失败。',
      };
      if (task.kind === 'wallet-notify' && result.retry === true) return outcome;
      await this.remember(task.id, outcome);
      await atomicJson(path, { status: 'finished', outcome });
      return outcome;
    }
  }
  private async settleWalletTask(
    task: ManagementTask,
    wallet: Wallet,
    groupsFor: (steamId: string) => Promise<string[]>,
    result: Record<string, Json>,
    checkpoint: () => Promise<void>,
  ) {
    const steam = task.steamId;
    if (!steam || !steamId64.test(steam)) throw new Rejected('玩家 SteamID64 无效。');
    if (task.kind === 'sync') {
      result.balance = await readArkShopBalance(wallet, steam);
      result.balanceSampledAt = new Date().toISOString();
      const groups = await groupsFor(steam).catch(() => undefined);
      if (groups) result.groups = groups;
      return;
    }
    const activity =
      task.payload.coinActivity === undefined
        ? undefined
        : coinActivitySchema.safeParse(task.payload.coinActivity);
    if (activity && !activity.success) throw new Rejected('金币活动参数无效。');
    let amount = Number(task.payload.amount);
    if (!activity && task.payload.shopRewardMultiplier !== undefined) {
      const multiplier = task.payload.shopRewardMultiplier;
      if (typeof multiplier !== 'number' || multiplier <= 0 || multiplier > 1_000_000)
        throw new Rejected('打卡金币倍率无效。');
      const config = task.payload.timedPointsReward
        ? { General: { TimedPointsReward: task.payload.timedPointsReward } }
        : wallet.config;
      result.shopRewardPoints = arkShopTimedPoints(config, await groupsFor(steam));
      amount = Math.min(maxCoinChange, Math.floor(result.shopRewardPoints * multiplier));
      if (!amount) throw new Rejected('当前权限组的打卡奖励为 0 金币。');
    }
    await checkpoint();
    Object.assign(
      result,
      await settleArkShopCoins(
        wallet,
        task.id,
        steam,
        activity?.data ?? { kind: 'adjust', amount },
      ),
    );
    result.balanceSampledAt = new Date().toISOString();
  }

  private async runMapTask(
    task: AgentManagementTask,
    result: Record<string, Json>,
    checkpoint: () => Promise<void>,
  ) {
    const instance = task.instance;
    const ask = (command: string) => this.send(instance, command);
    const steam = task.steamId;
    const recordBalance = async () => {
      const balance = parsePoints(await ask(`GetPlayerPoints ${steam}`));
      result.balance = balance;
      result.balanceSampledAt = new Date().toISOString();
      return balance;
    };
    const changePoints = async (before: number, amount: number) => {
      await checkpoint();
      result.reply = pluginReply(await ask(`ChangePoints ${steam} ${amount}`));
      expectSuccess(String(result.reply), /^Successfully set points[.!]?$/i);
      result.amount = amount;
      const balance = await recordBalance();
      if (balance === before)
        throw new Error(`ArkShop 回执为成功，读回余额仍为 ${before} 金币，请核实游戏内余额。`);
      return balance;
    };
    const recordGroups = async () => {
      const reply = await ask(`Permissions.PlayerGroups ${steam}`);
      result.groupsReply = pluginReply(reply).slice(0, 2000);
      const groups = parsePlayerPermissions(reply);
      result.groups = activePermissionGroups(groups);
      return groups;
    };
    if (
      ['sync', 'coins', 'vip-grant', 'vip-revoke', 'logout', 'wallet-notify'].includes(task.kind) &&
      (!steam || !steamId64.test(steam))
    )
      throw new Rejected('玩家 SteamID64 无效。');
    if (task.kind === 'wallet-bind') {
      result.wallet = await inspectArkShopWallet(
        await readArkShopWallet(this.config.root, this.config.hostId, task),
      );
    } else if (task.kind === 'wallet-notify') {
      await this.notifyWallet(task, result);
    } else if (isArkShopDatabaseTask(task)) {
      await withWalletConnection(this.config.root, async () => {
        const wallet = await readArkShopWallet(this.config.root, this.config.hostId, task);
        await this.settleWalletTask(
          task,
          wallet,
          (id) => readArkShopPermissions(this.config.root, instance.id, id),
          result,
          checkpoint,
        );
      });
    } else if (task.kind === 'shop-read')
      Object.assign(result, await readShop(this.config.root, instance.id, this.config.hostId));
    else if (task.kind === 'shop-publish') {
      // Hash validation happens before any write. A crash after the checkpoint is uncertain.
      const current = await readShop(this.config.root, instance.id, this.config.hostId);
      if (current.shopHash !== task.payload.expectedHash)
        throw new Rejected('主机商店配置已改变，请先重新读取。');
      const uiKey = arkShopUiKeySchema.safeParse(task.payload.uiKey);
      const expectedUiHash = task.payload.expectedUiHash;
      if (
        task.payload.uiKey !== undefined &&
        (!uiKey.success ||
          !current.shopUi.installed ||
          current.shopUi.error ||
          current.shopUi.hash !== expectedUiHash)
      )
        throw new Rejected('ArkShopUI 配置已改变或不可用，请重新预检热键。');
      const hotkey =
        uiKey.success && (typeof expectedUiHash === 'string' || expectedUiHash === null)
          ? { key: uiKey.data, expectedHash: expectedUiHash }
          : undefined;
      await checkpoint();
      Object.assign(
        result,
        await publishShop(
          this.config.root,
          instance.id,
          task.id,
          task.payload.config as Record<string, Json>,
          String(task.payload.expectedHash),
          this.config.hostId,
          hotkey,
        ),
      );
      result.filePublished = true;
      if (instance.status === 'running') {
        result.reloadReply = await ask('ArkShop.Reload');
        expectSuccess(String(result.reloadReply), /success|reload(ed)?/i);
        result.reloaded = true;
      } else result.reloaded = false;
    } else if (task.kind === 'sync') {
      const reads = await Promise.allSettled(
        task.payload.platform ? [recordGroups()] : [recordBalance(), recordGroups()],
      );
      const errors = reads.flatMap((read) =>
        read.status === 'rejected'
          ? [String(read.reason instanceof Error ? read.reason.message : read.reason)]
          : [],
      );
      if (errors.length) throw new Error(errors.join('；'));
    } else if (task.kind === 'logout') {
      const deadline = Date.parse(task.createdAt) + QQ_PLAYER_LOGOUT_TTL_MS;
      if (!Number.isFinite(deadline) || Date.now() >= deadline)
        throw new Rejected('下线请求已过期。');
      if (instance.status !== 'running' || instance.startedAt !== task.payload.serverStartedAt)
        throw new Rejected('地图已重启或停止，下线请求已结束。');
      await checkpoint();
      if (Date.now() >= deadline) throw new Rejected('下线请求已过期。');
      await ask(`KickPlayer ${steam}`);
      const players = pluginReply(await ask('ListPlayers'));
      if (!players || parsePlayerList(players).some((player) => player.steamId === steam))
        throw new Error('无法确认玩家已断开，请查看游戏服状态。');
      result.disconnected = true;
    } else if (task.kind === 'coins') {
      const parsed = task.payload.coinActivity
        ? coinActivitySchema.safeParse(task.payload.coinActivity)
        : undefined;
      if (parsed && !parsed.success) throw new Rejected('金币活动参数无效。');
      const activity = parsed?.data;
      if (activity && 'target' in activity) {
        await checkpoint();
        const settlement = await settleArkShopCoinTransfer(
          this.config.root,
          this.config.hostId,
          task,
          activity,
        ).catch(async (error: unknown) => {
          if (!(error instanceof ArkShopAccountError)) throw error;
          const balance =
            error.steamId === steam
              ? await this.send(instance, 'GetPlayerPoints ' + error.steamId, 2000)
                  .then(parsePoints)
                  .catch(() => null)
              : null;
          const rcon = balance === null ? '' : '当前地图 RCON 返回余额 ' + balance + ' 金币。';
          throw new CoinActivityRejected(
            '「' + instance.name + '」' + error.message + '。' + rcon + '本次未扣款。',
          );
        });
        Object.assign(result, settlement, { balanceSampledAt: new Date().toISOString() });
      } else {
        if (task.payload.coinDatabase)
          await readArkShopCoinConfiguration(this.config.root, this.config.hostId, task);
        let amount = Number(task.payload.amount);
        const multiplier = task.payload.shopRewardMultiplier;
        if (!activity && multiplier !== undefined) {
          if (
            typeof multiplier !== 'number' ||
            !Number.isFinite(multiplier) ||
            multiplier <= 0 ||
            multiplier > 1_000_000
          )
            throw new Rejected('打卡金币倍率无效。');
          const current = await readShop(this.config.root, instance.id, this.config.hostId);
          const groups = activePermissionGroups(await recordGroups());
          result.shopRewardPoints = arkShopTimedPoints(current.config, groups);
          amount = Math.min(maxCoinChange, Math.floor(result.shopRewardPoints * multiplier));
          if (!amount) throw new Rejected('当前权限组的打卡奖励为 0 金币。');
        }
        const before = parsePoints(await ask(`GetPlayerPoints ${steam}`));
        result.before = before;
        const settlement = settleCoinChange(activity ?? { kind: 'adjust', amount }, before);
        const balance = settlement.amount ? await changePoints(before, settlement.amount) : before;
        if (activity && balance !== settlement.balance)
          throw new Error(
            `预期余额为 ${settlement.balance} 金币，读回 ${balance} 金币，请核实游戏内余额。`,
          );
        Object.assign(result, settlement, {
          balance,
          balanceSampledAt: result.balanceSampledAt ?? new Date().toISOString(),
        });
      }
    } else if (task.kind === 'vip-grant' || task.kind === 'vip-revoke') {
      const group = String(task.payload.group);
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(group) || /admin|default|everyone/i.test(group))
        throw new Rejected('VIP 权限组无效。');
      const grant = task.kind === 'vip-grant';
      const hours = Number(task.payload.hours);
      if (grant) {
        if (!Number.isSafeInteger(hours) || hours < 1 || hours * 3600 > 2147483647)
          throw new Rejected('VIP 有效时长无效。');
        // The shop lists group names. Permissions must also have an actual group.
        // Creating an empty group is idempotent; extending a membership is not.
        const reply = pluginReply(await ask(`Permissions.AddGroup ${group}`));
        if (!/^Group already exists[.!]?$/i.test(reply)) {
          expectSuccess(reply, /^Successfully added group[.!]?$/i);
          result.groupCreated = true;
        }
      }
      await checkpoint();
      result.reply = pluginReply(
        await ask(
          grant
            ? `Permissions.AddTimed ${steam} ${group} ${hours} 0`
            : `Permissions.RemoveTimed ${steam} ${group}`,
        ),
      );
      expectSuccess(
        String(result.reply),
        grant
          ? /^Successfully added player to timed group[.!]?$/i
          : /^Successfully a?removed player from timed group[.!]?$/i,
      );
      result.group = group;
      const verified = await readVipReadback(
        this.config.root,
        instance.id,
        steam,
        group,
        grant,
        hours,
      );
      const groups = verified ?? (await recordGroups());
      if (verified) result.groups = activePermissionGroups(groups);
      const membership = groups.get(group);
      if (grant && (!groups.has(group) || membership?.active === false))
        throw new Error(`Permissions 读回结果中未确认 ${group} 已生效。`);
      if (!grant && groups.has(group))
        throw new Error(`Permissions 读回结果中仍有 ${group}，请检查永久组和限时组。`);
      result.expiresAt = grant
        ? new Date(Date.now() + (membership?.remainingSeconds ?? hours * 3600) * 1000).toISOString()
        : null;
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
    if (task.payload.platform) {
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
    const { wallet, signature } = await walletForMap(
      this.config.root,
      this.config.hostId,
      task.instance,
    );
    if (signature !== task.payload.walletSignature)
      throw new Rejected('此地图的 ArkShop 配置指向了其他账本。');
    // Read the current committed total, not a stale amount from an earlier job.
    const steam = task.steamId!;
    const balance = (await supportsBackgroundIO(
      this.config.root,
      task.instance.id,
      QQ_COMMANDS_PLUGIN,
    ))
      ? await readArkShopBalances(wallet, [steam])
          .then((rows) => rows.get(steam))
          .catch(() => undefined)
      : undefined;
    const response = await this.send(
      task.instance,
      'ArkControl.RefreshWallet ' + steam + (balance === undefined ? '' : ' ' + balance),
      2500,
    )
      .then(pluginReply)
      .catch(() => '');
    if (response === 'ARK_CONTROL_WALLET_REFRESH_V1 refreshed') return;
    if (response === 'ARK_CONTROL_WALLET_REFRESH_V1 unsupported')
      throw new Rejected('此地图缺少支持余额刷新的 ArkShop 或 ArkShopUI。');
    result.retry = true;
    throw new Rejected('地图暂未确认 ArkShopUI 余额已刷新。');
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
        const databaseTask = isArkShopDatabaseTask(task);
        if (!databaseTask && this.activeMaps.has(task.instanceId)) continue;
        if (!databaseTask) this.activeMaps.add(task.instanceId);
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
          if (!databaseTask) this.activeMaps.delete(task.instanceId);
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
          await this.sampleBalances(samples, instances);
          await this.client.request('/management/presence', { samples });
        }
      }
      await this.collectCommerce(instances);
    } finally {
      this.busy = false;
    }
  }
  private async sampleBalances(samples: PlayerPresence[], instances: AgentInstance[]) {
    const maps = new Map(instances.map((instance) => [instance.id, instance]));
    const candidates = samples.flatMap((sample) => {
      const instance = maps.get(sample.instanceId);
      if (!instance || (instance.shopMode ?? 'arkshop') !== 'arkshop') return [];
      if (
        instance.pid &&
        instance.plugins?.pid === instance.pid &&
        instance.plugins.loaded &&
        !instance.plugins.loaded.includes('arkshop')
      )
        return [];
      return sample.players
        .filter(({ steamId }) => steamId64.test(steamId))
        .map((player) => ({ instance, player, sample }));
    });
    if (!candidates.length) return;
    // Bound background RCON work and rotate through the online roster on larger hosts.
    const start = this.balanceCursor % candidates.length;
    const selected = [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, 24);
    this.balanceCursor = start + selected.length;
    const batches = new Map<string, { wallet: Wallet; entries: typeof selected }>();
    const fallback = new Map<string, (typeof selected)[number]>();
    const queueFallback = (entry: (typeof selected)[number]) => {
      const busy = this.busyMaps.get(entry.instance.id);
      if (busy && busy.pid === entry.instance.pid && Date.now() < busy.until) return;
      fallback.set(entry.instance.id + ':' + entry.player.steamId, entry);
    };
    for (const sample of new Set(selected.map((entry) => entry.sample))) {
      const instance = maps.get(sample.instanceId)!;
      const entries = selected.filter((entry) => entry.sample === sample);
      const binding = instance.arkShopGroup?.binding;
      const ledger = await walletForMap(this.config.root, this.config.hostId, instance).catch(
        () => null,
      );
      if (!ledger) {
        if (!binding) entries.forEach(queueFallback);
        continue;
      }
      const { wallet, signature } = ledger;
      if (
        binding &&
        (signature !== binding.signature ||
          wallet.descriptor.engine !== binding.engine ||
          (binding.engine === 'sqlite' && binding.hostId !== this.config.hostId))
      )
        continue;
      sample.walletSignature = signature;
      // A retained SQLite ledger keeps its public signature after moving files.
      // Share reads only within a scope and the same physical database.
      const key = JSON.stringify([playerScope(instance), signature, wallet.descriptor.signature]);
      const batch = batches.get(key);
      if (batch) batch.entries.push(...entries);
      else batches.set(key, { wallet, entries });
    }
    const ledgers = [...batches.values()];
    for (let offset = 0; offset < ledgers.length; offset += 4) {
      await Promise.all(
        ledgers.slice(offset, offset + 4).map(async ({ wallet, entries }) => {
          const ids = entries.map(({ player }) => player.steamId);
          const balances = await readArkShopBalances(wallet, ids).catch(() => null);
          for (const entry of entries) {
            const balance = balances?.get(entry.player.steamId);
            if (balance === undefined) queueFallback(entry);
            else entry.player.balance = balance;
          }
        }),
      );
    }
    const pending = [...fallback.values()];
    for (let offset = 0; offset < pending.length; offset += 4) {
      await Promise.allSettled(
        pending.slice(offset, offset + 4).map(async ({ instance, player }) => {
          player.balance = parsePoints(
            await this.send(instance, `GetPlayerPoints ${player.steamId}`, 2000),
          );
        }),
      );
    }
  }
  private async collectCommerce(instances: AgentInstance[]) {
    const statePath = inside(this.config.root, 'commerce-cursors.json');
    if (!Object.keys(this.cursors).length)
      Object.assign(this.cursors, await readJson(statePath, {}));
    for (const instance of instances) {
      if (instance.shopMode === 'platform') continue;
      const paths = (await filesBelow(pluginDirectory(this.config.root, instance.id, 'ArkShop')))
        .filter((path) => /\.log$/i.test(path) && /shop|log/i.test(path))
        .slice(-30);
      const serverLogs = inside(
        this.config.root,
        'instances',
        instance.id,
        'ShooterGame',
        'Binaries',
        'Win64',
        'logs',
      );
      paths.push(
        ...(await filesBelow(serverLogs)).filter((path) => /shop.*\.log$/i.test(path)).slice(-30),
      );
      paths.push(
        inside(
          this.config.root,
          'instances',
          instance.id,
          'ShooterGame',
          'Saved',
          'Logs',
          'ArkControlCommerce.jsonl',
        ),
      );
      for (const path of paths) {
        let info;
        try {
          info = await stat(path);
        } catch {
          continue;
        }
        const cursor = this.cursors[path] ?? { offset: 0, birth: info.birthtimeMs, remainder: '' };
        if (info.size < cursor.offset || info.birthtimeMs !== cursor.birth) {
          cursor.offset = 0;
          cursor.birth = info.birthtimeMs;
          cursor.remainder = '';
        }
        if (info.size === cursor.offset) continue;
        const file = await open(path, 'r');
        const bytes = Buffer.alloc(Math.min(262144, info.size - cursor.offset));
        let count = 0;
        try {
          count = (await file.read(bytes, 0, bytes.length, cursor.offset)).bytesRead;
        } finally {
          await file.close();
        }
        const complete = bytes.subarray(0, count).lastIndexOf(10) + 1;
        if (!complete) {
          if (count === bytes.length && count >= 262144)
            throw new Error('商店日志单行超过 256 KB，请检查日志文件。');
          continue;
        }
        const events: GameCommerceEvent[] = [];
        let position = 0;
        while (position < complete) {
          const newline = bytes.indexOf(10, position);
          const line = bytes.subarray(position, newline).toString('utf8').replace(/\r$/, '');
          const event = parseCommerceLine(
            line,
            instance.id,
            `${path}:${cursor.birth}:${cursor.offset + position}`,
          );
          if (event) events.push(event);
          position = newline + 1;
        }
        for (let index = 0; index < events.length; index += 100)
          await this.client.request('/management/events', {
            events: events.slice(index, index + 100),
          });
        this.cursors[path] = {
          offset: cursor.offset + complete,
          birth: cursor.birth,
          remainder: '',
        };
        await atomicJson(statePath, this.cursors);
      }
    }
  }
}
export function parseCommerceLine(
  line: string,
  instanceId: string,
  key: string,
): GameCommerceEvent | null {
  const eventId = createHash('sha256').update(key).digest('hex');
  try {
    const value = JSON.parse(line) as Record<string, unknown>;
    if (
      /^765\d{14}$/.test(String(value.steamId)) &&
      typeof value.kind === 'string' &&
      typeof value.eventId === 'string' &&
      typeof value.occurredAt === 'string' &&
      !Number.isNaN(Date.parse(value.occurredAt)) &&
      value.detail &&
      typeof value.detail === 'object' &&
      !Array.isArray(value.detail)
    )
      return {
        eventId: value.eventId,
        instanceId,
        steamId: String(value.steamId),
        kind: value.kind,
        occurredAt: value.occurredAt,
        detail: value.detail as Record<string, Json>,
      };
  } catch {
    /* ArkShop's normal log is plain text. Preserve it without guessing the price or delivery. */
  }
  const steam = line.match(/\((765\d{14})\)/)?.[1];
  if (!steam || !/buy|bought|purchase|sold|sell|trade|kit|points/i.test(line)) return null;
  const time = line.match(/\[(\d{4}-\d\d-\d\d [\d:.]+)\]/)?.[1];
  return {
    eventId,
    instanceId,
    steamId: steam,
    kind: 'arkshop-log',
    occurredAt:
      time && !Number.isNaN(Date.parse(time))
        ? new Date(time).toISOString()
        : new Date().toISOString(),
    detail: {
      raw: line.slice(0, 4000),
      coverage: 'ArkShop 已记录的事件；没有记录的扣币无法由余额补全',
    },
  };
}

export { prepareArkShopGroup } from './arkshop-group';
export { removeMapWithWallets } from './arkshop-ledgers';
