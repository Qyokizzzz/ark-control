import { expect, it } from 'vitest';
import { checkInReward } from './shop-catalog';
it('keeps Amount and CheckIn independent even when both exist', () => {
  const vip = { Amount: 401, CheckIn: 2000 };
  expect(checkInReward(vip, 'shop', 2.5)).toBe(1002);
  expect(checkInReward(vip, 'fixed', 2.5)).toBe(2000);
  expect(checkInReward({ Amount: 401 }, 'fixed', 1)).toBeNull();
  expect(checkInReward({ CheckIn: 2000 }, 'shop', 1)).toBeNull();
  expect(checkInReward(vip, 'shop', 0)).toBe(0);
  expect(checkInReward(vip, 'shop', 1000000)).toBe(100000000);
});
