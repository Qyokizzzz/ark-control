import { beforeEach, expect, it, vi } from 'vitest';
import type { ManagementState, ManagementTask } from '@ark-control/common';
import { useManagementStore } from './management';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/api', () => ({ request }));
const steamId = '76561198258861532';
const scopeId = 'cluster:test';
function state(version = 1, balance = 100) {
  return {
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
  expect(request).toHaveBeenCalledTimes(2);
});

function playerPage(page: number, ids: string[], total: number) {
  const snapshot = state();
  return {
    ...snapshot,
    page,
    total,
    players: ids.map((id) => ({ ...snapshot.players[0]!, steamId: id, id })),
    dinoGrants: ids.map((steamId) => ({ steamId })),
  };
}
it('appends one page at a time, keeps grants and refreshes the loaded range', async () => {
  useManagementStore.setState({ view: 'players', data: { ...state(), total: 2 } });
  request.mockResolvedValueOnce(playerPage(2, ['second'], 2));
  await Promise.all([get().loadMore(), get().loadMore()]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]![0]).toContain('page=2');
  expect(get().data!.players.map((p) => p.steamId)).toEqual([steamId, 'second']);
  expect(get().data!.dinoGrants).toEqual([{ steamId: 'second' }]);
  await get().loadMore();
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(playerPage(2, ['second', steamId], 2));
  await get().load();
  expect(request.mock.calls[1]![0]).toContain('throughPage=1');
  expect(get().data!.players.map((p) => p.steamId)).toEqual(['second', steamId]);
});
it('ignores a pending next page when the filter changes', async () => {
  useManagementStore.setState({ view: 'players', data: { ...state(), total: 3 } });
  let finish!: (value: unknown) => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(playerPage(1, ['online'], 1));
  const pending = get().loadMore();
  get().setFilter('online');
  finish(playerPage(2, ['late'], 3));
  await pending;
  expect(get().data).toMatchObject({ page: 1, total: 1, players: [{ steamId: 'online' }] });
  expect(get().loadingMore).toBe(false);
});
it('keeps existing rows on failure and reconciles duplicates after an online status change', async () => {
  useManagementStore.setState({ view: 'players', data: { ...state(), total: 2 } });
  request.mockRejectedValueOnce(new Error('offline'));
  await get().loadMore();
  expect(get().error).toBe('offline');
  expect(get().data!.players).toHaveLength(1);
  request
    .mockResolvedValueOnce(playerPage(2, [steamId], 2))
    .mockResolvedValueOnce(playerPage(2, ['new', steamId], 2));
  await get().loadMore();
  expect(request.mock.calls[2]![0]).toContain('throughPage=1');
  expect(get().data!.players.map((p) => p.steamId)).toEqual(['new', steamId]);
});
it('refreshes visible balances beyond the first page', async () => {
  const players = Array.from({ length: 40 }, (_, i) => ({
    ...state().players[0]!,
    steamId: String(i),
  }));
  useManagementStore.setState({ data: { ...state(), players } });
  request.mockResolvedValueOnce([]);
  await get().refreshBalances(new Set(['30', '31']));
  expect(request.mock.calls[0]![0]).toContain('ids=30%2C31');
});
