import { z } from 'zod';
import { steamIdSchema } from './player-events';

export const QQ_COIN_ACTIVITY_FEATURE = 'qq-coin-activity-v1';
export const QQ_COIN_TRANSFER_FEATURE = 'qq-coin-transfer-v1';
export const maxCoinBalance = 2_147_483_647;
export const maxCoinChange = 100_000_000;
const nonnegativeCoins = z.number().int().min(0).max(maxCoinChange);
export const coinActivityAmountSchema = nonnegativeCoins.min(1);
export const coinAdjustmentAmountSchema = z
  .number()
  .int()
  .min(-maxCoinChange)
  .max(maxCoinChange)
  .refine((amount) => amount !== 0);
const decimal = z
  .number()
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
    message: '最多填写两位小数。',
  });
const percent = decimal.min(0).max(100);
const multiplier = decimal.gt(1).max(maxCoinBalance);

export const probabilityTotal = (items: { probability: number }[]) =>
  items.reduce((total, item) => total + Math.round(item.probability * 100), 0);

export const coinRobSettingsSchema = z
  .object({
    enabled: z.boolean(),
    cooldownMinutes: z.number().int().min(0).max(525600).default(0),
    successRate: percent,
    failureCoins: nonnegativeCoins,
    tiers: z.array(z.object({ value: percent.gt(0), probability: percent })).max(30),
  })
  .refine((value) => !value.enabled || probabilityTotal(value.tiers) === 10_000, {
    path: ['tiers'],
    message: '抢钱成功后的各档概率合计须为 100%。',
  })
  .default(() => ({
    enabled: false,
    cooldownMinutes: 0,
    successRate: 30,
    failureCoins: 1000,
    tiers: [
      { value: 2, probability: 60 },
      { value: 5, probability: 30 },
      { value: 10, probability: 10 },
    ],
  }));

export const coinDoubleSettingsSchema = z
  .object({
    enabled: z.boolean(),
    cooldownMinutes: z.number().int().min(0).max(525600).default(0),
    tiers: z.array(z.object({ value: multiplier, probability: percent })).max(30),
  })
  .refine(
    (value) =>
      !value.enabled || (value.tiers.length > 0 && probabilityTotal(value.tiers) <= 10_000),
    {
      path: ['tiers'],
      message: '金币翻倍至少需要一档，成功率合计不能超过 100%。',
    },
  )
  .default(() => ({ enabled: false, cooldownMinutes: 0, tiers: [{ value: 2, probability: 50 }] }));

export function coinActivityTier(tiers: { probability: number; value: number }[], ticket: number) {
  for (const tier of tiers) {
    ticket -= Math.round(tier.probability * 100);
    if (ticket < 0) return tier.value;
  }
  return null;
}

export const coinActivitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('red-packet'), amount: coinActivityAmountSchema }),
  z.object({
    kind: z.literal('lottery'),
    cost: coinActivityAmountSchema,
    reward: nonnegativeCoins,
    prize: z.string().min(1).max(200),
  }),
  z.object({
    kind: z.literal('rob'),
    target: steamIdSchema,
    targetName: z.string().max(80),
    percent: percent.gt(0).nullable(),
    failureCoins: nonnegativeCoins,
    canFail: z.boolean(),
  }),
  z.object({
    kind: z.literal('double'),
    stake: coinActivityAmountSchema,
    multiplier: multiplier.nullable(),
  }),
  z.object({
    kind: z.literal('transfer'),
    target: steamIdSchema,
    targetName: z.string().max(80),
    amount: coinActivityAmountSchema,
  }),
]);
export type CoinActivity = z.infer<typeof coinActivitySchema>;
export type CoinChange = CoinActivity | { kind: 'adjust'; amount: number };

export interface CoinSettlement {
  before: number;
  balance: number;
  amount: number;
  targetBalance?: number;
  message?: string;
}

export class CoinActivityRejected extends Error {}

export function settleCoinChange(
  change: CoinChange,
  before: number,
  targetBefore?: number,
  balanceLimit = maxCoinBalance,
): CoinSettlement {
  let amount: number;
  let message: string | undefined;
  switch (change.kind) {
    case 'adjust':
      if (!coinAdjustmentAmountSchema.safeParse(change.amount).success)
        throw new CoinActivityRejected('金币变动必须是非零整数，单次最多一亿。');
      amount = change.amount;
      break;
    case 'red-packet':
      amount = change.amount;
      message = '抢到红包，获得 ' + amount + ' 金币。';
      break;
    case 'lottery':
      if (before < change.cost) throw new CoinActivityRejected('金币余额不足，未扣费。');
      amount = change.reward - change.cost;
      message =
        '消耗 ' +
        change.cost +
        ' 金币。' +
        (change.prize === '未中奖' ? '本次未中奖。' : '抽中 ' + change.prize + '。');
      break;
    case 'rob': {
      if (targetBefore === undefined || targetBefore < 1)
        throw new CoinActivityRejected('目标玩家没有可抢的金币。');
      if (change.canFail && before < change.failureCoins)
        throw new CoinActivityRejected('余额不足以支付失败赔付。');
      const rate = change.percent;
      amount =
        rate === null
          ? -change.failureCoins
          : Math.floor((targetBefore * Math.round(rate * 100)) / 10_000);
      if (rate !== null && !amount)
        throw new CoinActivityRejected('按抽中的比例，目标金额不足 1 金币。');
      message =
        rate === null
          ? '抢钱失败，' + change.failureCoins + ' 金币已转给 ' + change.targetName + '。'
          : '抢钱成功，从 ' + change.targetName + ' 获得 ' + amount + ' 金币（' + rate + '%）。';
      break;
    }
    case 'double':
      if (before < change.stake) throw new CoinActivityRejected('金币余额不足，未扣费。');
      amount =
        change.multiplier === null
          ? -change.stake
          : Math.floor((change.stake * (Math.round(change.multiplier * 100) - 100)) / 100);
      message =
        change.multiplier === null
          ? '翻倍失败，扣除 ' + change.stake + ' 金币。'
          : '翻倍成功（×' + change.multiplier + '），净赚 ' + amount + ' 金币。';
      break;
    case 'transfer':
      if (targetBefore === undefined) throw new CoinActivityRejected('收款账户未就绪。');
      if (before < change.amount) throw new CoinActivityRejected('金币余额不足，转账未执行。');
      amount = -change.amount;
      message = `已向 ${change.targetName || change.target} 转账 ${change.amount} 金币。`;
      break;
  }
  const balance = before + amount;
  const targetBalance =
    'target' in change && targetBefore !== undefined ? targetBefore - amount : undefined;
  // Credits can partially repay a negative wallet. Ordinary debits may not overdraw it.
  const valid = (value: number, previous: number) =>
    Number.isSafeInteger(value) && value >= Math.min(0, previous) && value <= balanceLimit;
  if (
    !valid(balance, before) ||
    (targetBalance !== undefined && !valid(targetBalance, targetBefore!))
  )
    throw new CoinActivityRejected('结算后的金币余额超出范围，本次未扣款。');
  return {
    before,
    balance,
    amount,
    ...(targetBalance === undefined ? {} : { targetBalance }),
    ...(message === undefined ? {} : { message }),
  };
}
