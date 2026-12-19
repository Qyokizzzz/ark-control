import { beforeEach, expect, it, vi } from 'vitest';
import type { ManagementState, ManagementTask } from '@ark-control/common';
import { useManagementStore } from './management';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/api', () => ({ request }));
const steamId = '76561198258861532';
const scopeId = 'cluster:test';
function state(version = 1, balance = 100) {
  return {
    shopMode: 'platform',
    page: 1,
    scopes: [{ id: scopeId }],
    tasks: [],
    players: [
      {
        scopeId,
        steamId,
        balance,
        balanceVersion: version,
        balanceUpdatedAt: 'initial',
      },
    ],
  } as unknown as ManagementState;
}
const task = {
  id: 'op',
  scopeId,
  steamId,
  kind: 'coins',
  status: 'succeeded',
  payload: { platform: true },
  result: { balance: 0, version: 2 },
  completedAt: 'after',
} as unknown as ManagementTask;
const get = useManagementStore.getState;
beforeEach(() => {
  request.mockReset();
  get().clear();
  useManagementStore.setState({ data: state(), scopeId });
});

it('reflects a committed debit immediately, without waiting for the agent or a full reload', async () => {
  expect(get().applySettlement(task)).toBe(0);
  expect(request).not.toHaveBeenCalled();
  expect(get().data!.players[0]).toMatchObject({ balance: 0, balanceVersion: 2 });
  expect(get().data!.tasks).toEqual([task]);
  request.mockResolvedValueOnce(state(3, 1200).players);
  await get().refreshBalances();
  expect(request.mock.calls[0]![0]).toContain('/management/platform/balances?');
  expect(get().data!.players[0]).toMatchObject({ balance: 1200, balanceVersion: 3 });
  get().applySettlement(task);
  expect(get().data!.players[0]!.balance).toBe(1200);
});

it('rejects late page and balance snapshots without replacing newer player info or shop drafts', async () => {
  useManagementStore.setState({ draftText: 'preserved' });
  request.mockResolvedValueOnce(state()).mockResolvedValueOnce(state().players);
  const full = get().load('players');
  const poll = get().refreshBalances();
  get().applySettlement(task);
  await Promise.all([full, poll]);
  expect(get().data!.players[0]).toMatchObject({
    balance: 0,
    balanceVersion: 2,
    balanceUpdatedAt: 'after',
  });
  expect(get().draftText).toBe('preserved');
});

it('does not expose a prior balance after a permission, scope or mode change', async () => {
  const restricted = state();
  restricted.players[0]!.balance = null;
  delete restricted.players[0]!.balanceVersion;
  request.mockResolvedValueOnce(restricted);
  await get().load('players');
  expect(get().data!.players[0]!.balance).toBeNull();
  await get().refreshBalances();
  expect(request).toHaveBeenCalledTimes(1);
  useManagementStore.setState({ data: state() });
  request.mockResolvedValueOnce(state(4, 500).players);
  const poll = get().refreshBalances();
  useManagementStore.setState({ scopeId: 'cluster:other' });
  await poll;
  expect(get().applySettlement(task)).toBeUndefined();
  expect(get().data!.players[0]!.balance).toBe(100);
  useManagementStore.setState({ scopeId, data: { ...state(), shopMode: 'arkshop' } });
  await get().refreshBalances();
  expect(get().applySettlement(task)).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
});

it('discards legacy wallet errors on a mode switch even when an older refresh finishes late', async () => {
  const legacy = {
    ...state(),
    shopMode: 'arkshop' as const,
    tasks: [{ kind: 'wallet-bind', error: 'SQLite' } as ManagementTask],
  };
  useManagementStore.setState({ data: legacy });
  let finish!: (value: ManagementState) => void;
  request
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ mode: 'platform' })
    .mockResolvedValueOnce(state());
  const old = get().load();
  await get().switchMode(scopeId, 'platform');
  finish(legacy);
  await old;
  expect(get().data?.shopMode).toBe('platform');
  expect(get().data?.tasks).toEqual([]);
});
