import { z } from 'zod';
import { steamIdSchema } from './player-events';

export const QQ_COIN_ACTIVITY_FEATURE = 'qq-coin-activity-v1';
export const maxCoinBalance = 2_147_483_647;
const nonnegativeCoins = z.number().int().min(0).max(100_000_000);
export const coinActivityAmountSchema = nonnegativeCoins.min(1);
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
  .default(() => ({ enabled: false, tiers: [{ value: 2, probability: 50 }] }));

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
]);
export type CoinActivity = z.infer<typeof coinActivitySchema>;

export interface CoinActivitySettlement {
  before: number;
  balance: number;
  amount: number;
  targetBalance?: number;
  message: string;
}

export class CoinActivityRejected extends Error {}

export function settleCoinActivity(
  activity: CoinActivity,
  before: number,
  targetBefore?: number,
): CoinActivitySettlement {
  let amount: number;
  let message: string;
  let targetBalance: number | undefined;
  switch (activity.kind) {
    case 'red-packet':
      amount = activity.amount;
      message = '抢到红包，获得 ' + amount + ' 金币。';
      break;
    case 'lottery':
      if (before < activity.cost) throw new CoinActivityRejected('金币余额不足，未扣费。');
      amount = activity.reward - activity.cost;
      message =
        '消耗 ' +
        activity.cost +
        ' 金币。' +
        (activity.prize === '未中奖' ? '本次未中奖。' : '抽中 ' + activity.prize + '。');
      break;
    case 'rob': {
      if (targetBefore === undefined || targetBefore < 1)
        throw new CoinActivityRejected('目标玩家没有可抢的金币。');
      if (activity.canFail && before < activity.failureCoins)
        throw new CoinActivityRejected('余额不足以支付失败赔付。');
      const rate = activity.percent;
      amount =
        rate === null
          ? -activity.failureCoins
          : Math.floor((targetBefore * Math.round(rate * 100)) / 10_000);
      if (rate !== null && !amount)
        throw new CoinActivityRejected('按抽中的比例，目标金额不足 1 金币。');
      targetBalance = targetBefore - amount;
      message =
        rate === null
          ? '抢钱失败，' + activity.failureCoins + ' 金币已转给 ' + activity.targetName + '。'
          : '抢钱成功，从 ' + activity.targetName + ' 获得 ' + amount + ' 金币（' + rate + '%）。';
      break;
    }
    case 'double':
      if (before < activity.stake) throw new CoinActivityRejected('金币余额不足，未扣费。');
      amount =
        activity.multiplier === null
          ? -activity.stake
          : Math.floor((activity.stake * (Math.round(activity.multiplier * 100) - 100)) / 100);
      message =
        activity.multiplier === null
          ? '翻倍失败，扣除 ' + activity.stake + ' 金币。'
          : '翻倍成功（×' + activity.multiplier + '），净赚 ' + amount + ' 金币。';
      break;
  }
  const balance = before + amount;
  if (
    [balance, targetBalance ?? 0].some(
      (value) => !Number.isSafeInteger(value) || value < 0 || value > maxCoinBalance,
    )
  )
    throw new CoinActivityRejected('结算后的金币余额超出范围，本次未扣款。');
  return {
    before,
    balance,
    amount,
    ...(targetBalance === undefined ? {} : { targetBalance }),
    message,
  };
}
