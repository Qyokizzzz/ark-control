import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { activeManagement, coinActivityAmountSchema, coinActivityTier } from '@ark-control/common';
import type {
  CoinActivity,
  ManagedPlayer,
  ManagementTask,
  PlayerLinkSettings,
} from '@ark-control/common';
import { ControlService } from '@/control';
import { BusinessError, Database } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { ManagementService } from '@/management/management.service';

export type PlayerCommandResponse = string | { text: string; taskId: string };
export function activityReply(task: ManagementTask): PlayerCommandResponse {
  if (task.status === 'succeeded')
    return typeof task.result?.message === 'string' ? task.result.message : '金币操作已结算。';
  if (!activeManagement(task)) return task.error ?? '金币操作已结束，请查看经济流水。';
  return { text: '金币操作已排队，结果以到账和经济流水为准。', taskId: task.id };
}

const requestKey = (...parts: (string | number)[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const parseCoins = (input: string) =>
  /^\d{1,9}$/.test(input) ? coinActivityAmountSchema.safeParse(Number(input)).data : undefined;
type CoinRequest =
  | { amount: number }
  | { shopRewardMultiplier: number; fixedCheckIn: boolean }
  | { coinActivity: CoinActivity };
const reasons = { double: '金币翻倍', rob: '抢钱', transfer: '玩家转账' } as const;

@Injectable()
export class QqCoinCommands {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ManagementService) private readonly management: ManagementService,
    @Inject(ControlService) private readonly control: ControlService,
  ) {}

  async submit(
    player: ManagedPlayer,
    change: CoinRequest,
    reason: string,
    connection: Connection,
    options: { claimId?: string; instanceId?: string; idempotencyKey?: string } = {},
  ) {
    const [task] = await this.management.enqueue(
      {
        kind: 'coins',
        scopeId: player.scopeId,
        steamId: player.steamId,
        ...change,
        coinClaimId: options.claimId,
        instanceId: options.instanceId,
        replyInGame: 'coinActivity' in change ? Boolean(options.instanceId) : undefined,
        idempotencyKey: options.idempotencyKey ?? randomUUID(),
        reason,
      },
      connection,
    );
    if (!task)
      throw new BusinessError('COIN_ACTIVITY_UNAVAILABLE', '当前互通组没有可用的钱包。', 409);
    return task;
  }

  private async play(
    player: ManagedPlayer,
    activity: Extract<CoinActivity, { kind: keyof typeof reasons }>,
    connection: Connection,
    instanceId?: string,
    cooldownMinutes = 0,
  ): Promise<PlayerCommandResponse> {
    // Both channels settle inside the same database transaction. Key by initiator, never by stake or target.
    const cooldownId = requestKey('coin-cooldown', player.scopeId, player.steamId, activity.kind);
    if (cooldownMinutes > 0) {
      const last = await this.db.get('player-reward-claims', cooldownId, connection);
      if (last) {
        const seconds = Math.ceil(
          (Date.parse(last.at) + cooldownMinutes * 60000 - Date.now()) / 1000,
        );
        if (seconds > 0)
          return (
            reasons[activity.kind] +
            '冷却中，' +
            (seconds >= 60 ? Math.floor(seconds / 60) + '分' : '') +
            (seconds % 60) +
            '秒后可再次使用。'
          );
      }
    }
    const details: (number | string)[] =
      activity.kind === 'double' ? [activity.stake] : [activity.target];
    if (activity.kind === 'transfer') details.push(activity.amount);
    const id = requestKey('coin-debounce', player.id, activity.kind, ...details);
    const previous = await this.db.get('player-command-replies', id, connection);
    if (previous?.taskId) {
      const task = await this.db.get('management-tasks', previous.taskId, connection);
      if (task && (activeManagement(task) || task.status === 'uncertain'))
        return task.status === 'uncertain' ? '上次同一指令的结算待核实。' : activityReply(task);
      if (Date.now() - Date.parse(previous.createdAt) < 3000)
        return task ? activityReply(task) : previous.text;
    }
    const result = await this.submit(
      player,
      { coinActivity: activity },
      reasons[activity.kind],
      connection,
      { instanceId },
    );
    if (cooldownMinutes > 0 && result.status === 'succeeded') {
      await this.db.put(
        'player-reward-claims',
        {
          id: cooldownId,
          scopeId: player.scopeId,
          steamId: player.steamId,
          at: new Date().toISOString(),
          amount: 0,
          taskId: result.id,
        },
        connection,
      );
    }
    const reply = activityReply(result);
    await this.db.put(
      'player-command-replies',
      {
        id,
        taskId: result.id,
        text: typeof reply === 'string' ? reply : reply.text,
        createdAt: new Date().toISOString(),
      },
      connection,
    );
    return reply;
  }

  double(
    settings: PlayerLinkSettings,
    player: ManagedPlayer,
    args: string,
    connection: Connection,
    instanceId?: string,
  ) {
    if (!settings.coinDouble.enabled) return '此互通组尚未启用金币翻倍。';
    const stake = parseCoins(args);
    if (!stake)
      return '用法 ' + (instanceId ? '/' : '') + settings.aliases['coin-double'][0] + ' 金额。';
    return this.play(
      player,
      {
        kind: 'double',
        stake,
        multiplier: coinActivityTier(settings.coinDouble.tiers, randomInt(10_000)),
      },
      connection,
      instanceId,
      settings.coinDouble.cooldownMinutes,
    );
  }

  rob(
    settings: PlayerLinkSettings,
    player: ManagedPlayer,
    target: ManagedPlayer,
    targetName: string,
    connection: Connection,
  ) {
    const rule = settings.coinRob;
    if (!rule.enabled) return '此互通组尚未启用抢钱。';
    if (target.id === player.id) return '请选择其他玩家。';
    const success = randomInt(10_000) < Math.round(rule.successRate * 100);
    return this.play(
      player,
      {
        kind: 'rob',
        target: target.steamId,
        targetName,
        percent: success ? coinActivityTier(rule.tiers, randomInt(10_000)) : null,
        failureCoins: rule.failureCoins,
        canFail: rule.successRate < 100,
      },
      connection,
      undefined,
      rule.cooldownMinutes,
    );
  }

  transfer(
    player: ManagedPlayer,
    target: Pick<ManagedPlayer, 'steamId' | 'name'>,
    amount: number,
    connection: Connection,
    instanceId?: string,
  ) {
    if (target.steamId === player.steamId) return '请选择其他玩家。';
    return this.play(
      player,
      { kind: 'transfer', target: target.steamId, targetName: target.name, amount },
      connection,
      instanceId,
    );
  }

  async sendPacket(
    settings: PlayerLinkSettings,
    args: string,
    sender: string,
    connection: Connection,
  ) {
    const [amountText, countText, minutesText = '10', extra] = args.split(/\s+/u);
    const amount = parseCoins(amountText ?? '');
    const shares = parseCoins(countText ?? '');
    const minutes = parseCoins(minutesText);
    if (extra || !amount || !shares || shares > amount || !minutes || minutes > 525600)
      return (
        '用法 ' +
        settings.aliases['red-packet-send'][0] +
        ' 总金币 份数 [有效分钟]。每份至少 1 金币。'
      );
    const now = Date.now();
    const packet = await this.db.get('qq-red-packets', settings.scopeId, connection);
    if (packet && packet.sharesLeft && Date.parse(packet.expiresAt) > now)
      return '本互通组还有一轮红包可领。';
    await this.db.put(
      'qq-red-packets',
      {
        id: settings.scopeId,
        packetId: randomUUID(),
        coinsLeft: amount,
        sharesLeft: shares,
        expiresAt: new Date(now + minutes * 60_000).toISOString(),
      },
      connection,
    );
    await this.control.audit(
      'QQ 发红包',
      settings.scopeId,
      sender + ' · 系统发放 ' + amount + ' 金币 · ' + shares + ' 份',
      connection,
    );
    return (
      '系统发放 ' +
      amount +
      ' 金币红包，共 ' +
      shares +
      ' 份，有效 ' +
      minutes +
      ' 分钟。发送 ' +
      settings.aliases['red-packet-claim'][0] +
      ' 领取。'
    );
  }

  async claimPacket(
    player: ManagedPlayer,
    connection: Connection,
    instanceId?: string,
  ): Promise<PlayerCommandResponse> {
    const packet = await this.db.get('qq-red-packets', player.scopeId, connection);
    if (!packet || Date.parse(packet.expiresAt) <= Date.now()) return '当前没有可领取的红包。';
    const id = requestKey('red-packet', packet.packetId, player.steamId);
    if (await this.db.get('qq-red-packet-claims', id, connection)) return '你已提交此红包的领取。';
    if (!packet.sharesLeft) return '这轮红包已抢完。';
    const amount =
      packet.sharesLeft === 1
        ? packet.coinsLeft
        : randomInt(
            1,
            Math.min(
              packet.coinsLeft - packet.sharesLeft + 1,
              Math.floor((2 * packet.coinsLeft) / packet.sharesLeft),
            ) + 1,
          );
    const task = await this.submit(
      player,
      { coinActivity: { kind: 'red-packet', amount } },
      '系统红包',
      connection,
      {
        claimId: id,
        instanceId,
      },
    );
    await this.db.put(
      'qq-red-packet-claims',
      {
        id,
        scopeId: player.scopeId,
        packetId: packet.packetId,
        amount,
      },
      connection,
    );
    await this.db.put(
      'qq-red-packets',
      {
        ...packet,
        coinsLeft: packet.coinsLeft - amount,
        sharesLeft: packet.sharesLeft - 1,
      },
      connection,
    );
    return activityReply(task);
  }
}
