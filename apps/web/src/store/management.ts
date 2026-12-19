import { create } from 'zustand';
import type {
  ArkShopUiKey,
  ManagedPlayer,
  ManagementState,
  ManagementTask,
  PlatformBalance,
  ShopDraft,
} from '@ark-control/common';
import { request } from '@/api';

type View = 'full' | 'players';

// A poll started before a payment may finish after its committed response.
type Snapshot = Pick<ManagedPlayer, 'steamId' | 'balance' | 'balanceVersion' | 'balanceUpdatedAt'>;
function mergeBalances(players: ManagementState['players'], balances: Snapshot[]) {
  const byId = new Map(balances.map((b) => [b.steamId, b]));
  return players.map((player) => {
    const next = byId.get(player.steamId);
    if (
      player.balanceVersion === undefined ||
      next?.balanceVersion === undefined ||
      next.balance === null ||
      player.balanceVersion >= next.balanceVersion
    )
      return player;
    const { balance, balanceVersion, balanceUpdatedAt } = next;
    return { ...player, balance, balanceVersion, balanceUpdatedAt };
  });
}

function resetPlayers(data: ManagementState | null) {
  return {
    page: 1,
    error: null,
    data: data && { ...data, players: [], total: 0, dinoGrants: [], materialGrants: [] },
  };
}

interface State {
  view: View;
  applySettlement: (task: ManagementTask) => number | undefined;
  refreshBalances: (visible?: ReadonlySet<string>) => Promise<void>;
  balanceError: string | null;
  data: ManagementState | null;
  scopeId: string;
  query: string;
  filter: string;
  page: number;
  loading: boolean;
  error: string | null;
  draftText: string;
  draftUiKey: ArkShopUiKey | null;
  draftRevision: number;
  dirty: boolean;
  select: (scopeId: string) => void;
  search: (query: string) => void;
  setFilter: (filter: string) => void;
  loadMore: () => Promise<void>;
  loadingMore: boolean;
  load: (view?: View, append?: boolean) => Promise<void>;
  setDraft: (text: string) => void;
  setDraftUiKey: (key: ArkShopUiKey) => void;
  saveDraft: () => Promise<void>;
  resetDraft: () => void;
  clear: () => void;
}
let generation = 0;
const initial = {
  view: 'full' as View,
  balanceError: null,
  data: null,
  scopeId: '',
  query: '',
  filter: 'all',
  page: 1,
  loading: false,
  loadingMore: false,
  error: null,
  draftText: '',
  draftUiKey: null,
  draftRevision: 0,
  dirty: false,
};
export const useManagementStore = create<State>((set, get) => ({
  ...initial,
  select: (scopeId) => {
    generation++;
    set({
      scopeId,
      balanceError: null,
      data: null,
      page: 1,
      draftText: '',
      draftUiKey: null,
      draftRevision: 0,
      dirty: false,
    });
    void get().load();
  },
  search: (query) => {
    generation++;
    set({ query, ...resetPlayers(get().data) });
    void get().load();
  },
  setFilter: (filter) => {
    generation++;
    set({ filter, ...resetPlayers(get().data) });
    void get().load();
  },
  loadMore: async () => {
    const { view, data, loading } = get();
    if (loading || view !== 'players' || !data || data.players.length >= data.total) return;
    await get().load('players', true);
  },
  applySettlement: (task) => {
    const { scopeId, data } = get();
    const { balance, version } = task.result ?? {};
    if (
      !data ||
      task.scopeId !== scopeId ||
      !task.steamId ||
      task.kind !== 'coins' ||
      task.status !== 'succeeded' ||
      !task.payload.platform ||
      typeof balance !== 'number' ||
      typeof version !== 'number'
    )
      return;
    const players = mergeBalances(data.players, [
      {
        steamId: task.steamId,
        balance,
        balanceVersion: version,
        balanceUpdatedAt: task.completedAt ?? task.createdAt,
      },
    ]);
    set({
      data: {
        ...data,
        players,
        tasks: [task, ...data.tasks.filter((t) => t.id !== task.id)].slice(0, 100),
      },
    });
    return balance;
  },
  refreshBalances: async (visible) => {
    const { data, scopeId } = get();
    if (!data || !scopeId) return;
    const ids = data.players
      .filter((p) => p.balanceVersion !== undefined && (!visible || visible.has(p.steamId)))
      .slice(0, 25)
      .map((p) => p.steamId);
    if (!ids.length) return;
    const current = () => get().scopeId === scopeId;
    try {
      const query = new URLSearchParams({ scopeId, ids: ids.join(',') });
      const balances = await request<PlatformBalance[]>('/management/platform/balances?' + query);
      if (!current()) return;
      const latest = get().data!;
      const players = mergeBalances(latest.players, balances);
      if (players.some((player, i) => player !== latest.players[i]) || get().balanceError)
        set({ data: { ...latest, players }, balanceError: null });
    } catch (failure) {
      if (current())
        set({ balanceError: failure instanceof Error ? failure.message : '刷新余额失败。' });
    }
  },
  load: async (view = get().view, append = false) => {
    const token = ++generation;
    const { scopeId, query, filter } = get();
    const page = view === 'players' ? get().page + Number(append) : 1;
    set({ loading: true, loadingMore: append, view });
    try {
      const params = new URLSearchParams({
        view,
        q: query,
        filter,
        page: String(page),
        ...(page > 1 && !append ? { throughPage: '1' } : {}),
        ...(scopeId ? { scopeId } : {}),
      });
      const data = await request<ManagementState>(`/management?${params}`);
      if (token !== generation) return;
      const state = get();
      if (state.data && state.scopeId === scopeId && data.scopes.some((s) => s.id === scopeId)) {
        if (append) {
          // A changing online order can move a player across the requested boundary.
          const seen = new Set(state.data.players.map((p) => p.steamId));
          if (
            data.page !== page ||
            !data.players.length ||
            data.players.some((p) => seen.has(p.steamId))
          ) {
            set({ page: data.page });
            return get().load('players');
          }
          data.players = [...state.data.players, ...data.players];
          if (data.dinoGrants)
            data.dinoGrants = [...(state.data.dinoGrants ?? []), ...data.dinoGrants];
          if (data.materialGrants)
            data.materialGrants = [...(state.data.materialGrants ?? []), ...data.materialGrants];
          data.tasks = [
            ...data.tasks,
            ...state.data.tasks.filter((task) => !data.tasks.some((next) => next.id === task.id)),
          ];
        }
        data.players = mergeBalances(data.players, state.data.players);
      }
      set({
        data,
        balanceError: null,
        page: data.page,
        scopeId: data.scopes.some(({ id }) => id === scopeId)
          ? scopeId
          : (data.scopes[0]?.id ?? ''),
        error: null,
        ...(view === 'full' && !state.dirty
          ? {
              draftText: JSON.stringify(
                data.shop?.config ?? { General: {}, ShopItems: {}, SellItems: {}, Kits: {} },
                null,
                2,
              ),
              draftUiKey: data.shop?.uiKey ?? null,
              draftRevision: data.shop?.revision ?? 0,
            }
          : {}),
      });
    } catch (error) {
      if (token === generation)
        set({ error: error instanceof Error ? error.message : '加载失败。' });
    } finally {
      if (token === generation) set({ loading: false, loadingMore: false });
    }
  },
  setDraft: (draftText) => set({ draftText, dirty: true }),
  setDraftUiKey: (draftUiKey) => set({ draftUiKey, dirty: true }),
  resetDraft: () => {
    const { data } = get();
    set({
      draftText: JSON.stringify(data?.shop?.config ?? {}, null, 2),
      draftUiKey: data?.shop?.uiKey ?? null,
      draftRevision: data?.shop?.revision ?? 0,
      dirty: false,
    });
  },
  saveDraft: async () => {
    const state = get();
    const draft = await request<ShopDraft>('/management/shop', 'POST', {
      scopeId: state.scopeId,
      revision: state.draftRevision,
      config: JSON.parse(state.draftText),
      ...(state.draftUiKey ? { uiKey: state.draftUiKey } : {}),
    });
    const current = get();
    if (current.scopeId !== state.scopeId) return;
    set({
      draftRevision: draft.revision,
      ...(current.draftText === state.draftText && current.draftUiKey === state.draftUiKey
        ? {
            draftText: JSON.stringify(draft.config, null, 2),
            draftUiKey: draft.uiKey ?? null,
            dirty: false,
          }
        : {}),
    });
    await get().load();
  },
  clear: () => {
    generation++;
    set(initial);
  },
}));
