import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  MenuItem,
  CircularProgress,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { PlusIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  activeBan,
  createOperationId,
  dinoGrantOutcomeLabels,
  dinoGrantResultLabel,
  getDinoGrantSpecies,
  getMaterialGrantItem,
  playerKey,
} from '@ark-control/common';
import type {
  ManagedPlayer,
  ManagementState,
  ManagementTask,
  PlayerBan,
  LedgerEntry,
  MaterialGrantView,
} from '@ark-control/common';
import { request } from '@/api';
import { useManagementStore, useUiStore, useWorkspaceStore } from '@/store';
import {
  ConfirmDialog,
  Empty,
  FormDialog,
  PageHeading,
  Surface,
  formatDate,
  ManagementScope,
} from '@/components';
import type { Field, FormValues } from '@/components';
import DinoGrantDialog from '@/components/DinoGrantDialog';
import MaterialGrantDialog from '@/components/MaterialGrantDialog';
import PlayerSurvivors from './PlayerSurvivors';
import { playerSurvivors } from './player-survivors';

const taskLabels: Record<string, string> = {
  coins: '调整金币',
  'vip-grant': '发放 / 续期 VIP',
  'vip-revoke': '撤销 VIP',
  ban: '封禁用户',
  unban: '解除封禁',
  logout: '玩家自助下线',
  'platform-courier-send': '寄快递',
  'platform-courier-claim': '收快递',
  'platform-suicide': '自杀扣费',
  'platform-buy': '购买商品',
  'platform-transfer': '转账',
  'platform-sell': '出售物资',
  'platform-kit': '领取礼包',
  'platform-buy-kit': '购买礼包',
  'platform-reward': '在线奖励',
  'platform-adjust': '插件调整金币',
};
const states: Record<string, string> = {
  pending: '等待交付',
  queued: '等待执行',
  leased: '已领取',
  executing: '正在执行',
  succeeded: '成功',
  failed: '失败',
  uncertain: '结果未知',
  cancelled: '已取消',
};
function MaterialReceipt({ grant, online }: { grant: MaterialGrantView; online: boolean }) {
  const { t } = useTranslation();
  const result =
    grant.outcome === 'delivered'
      ? '已发放'
      : grant.outcome === 'partial'
        ? '部分物资已发放'
        : grant.outcome === 'material-unavailable'
          ? '目标地图没有所选物资'
          : grant.outcome === 'no-items-delivered'
            ? '游戏未接收物资'
            : grant.outcome
              ? dinoGrantOutcomeLabels[grant.outcome]
              : grant.status === 'queued' && !online
                ? '等待玩家上线'
                : states[grant.status]!;
  const summary = (
    <Typography
      component="span"
      variant="body2"
      color={
        grant.status === 'failed' || grant.status === 'uncertain'
          ? 'warning.main'
          : 'text.secondary'
      }
    >
      {t('物资发放')} · {t(result)} · {grant.itemIds.length} 种
    </Typography>
  );
  return grant.amounts?.length ? (
    <Box component="details" sx={{ mt: 1 }}>
      <Box component="summary" sx={{ cursor: 'pointer' }}>
        {summary}
      </Box>
      <Box component="ul" sx={{ mt: 0.5, mb: 0 }}>
        {grant.amounts.map(({ id, delivered }) => (
          <Typography key={id} component="li" variant="body2">
            {getMaterialGrantItem(id)?.name ?? id} · {delivered.toLocaleString()} /{' '}
            {grant.quantity.toLocaleString()}
          </Typography>
        ))}
      </Box>
    </Box>
  ) : (
    <Box role="status" sx={{ mt: 1 }}>
      {summary}
    </Box>
  );
}

type Dialog = {
  kind: string;
  player?: ManagedPlayer;
  task?: ManagementTask;
  ban?: PlayerBan;
  requestId?: string;
};
export default function Players() {
  const { t } = useTranslation();
  const {
    data,
    scopeId,
    query,
    filter,
    load,
    applySettlement,
    refreshBalances,
    balanceError,
    search,
    setFilter,
    loadMore,
    loading,
    loadingMore,
    error,
  } = useManagementStore();
  const [tab, setTab] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const visible = useRef(new Set<string>());
  const hasMore = !!data && data.players.length < data.total;
  useEffect(() => {
    const sentinel = more.current;
    if (!sentinel || tab !== 0 || !hasMore || loading || error || !window.IntersectionObserver)
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && sentinel.isConnected) void loadMore();
      },
      { rootMargin: '500px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [tab, hasMore, loading, error, loadMore, data?.players.length]);
  useEffect(() => {
    const container = list.current;
    if (tab !== 0 || !container || !window.IntersectionObserver) return;
    const ids = visible.current;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.getAttribute('data-player');
          if (id) {
            if (entry.isIntersecting) ids.add(id);
            else ids.delete(id);
          }
        }
      },
      { rootMargin: '300px 0px' },
    );
    container.querySelectorAll('[data-player]').forEach((card) => observer.observe(card));
    return () => {
      observer.disconnect();
      ids.clear();
    };
  }, [scopeId, tab, data?.players]);
  const workspace = useWorkspaceStore((state) => state.data);
  const notify = useUiStore((state) => state.notify);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [unlinking, setUnlinking] = useState<ManagementState['players'][number] | null>(null);
  const [dinoTarget, setDinoTarget] = useState<string | null>(null);
  const [materialTarget, setMaterialTarget] = useState<string | null>(null);
  const dinoPlayer = data?.players.find(
    (player) => playerKey(player.scopeId, player.steamId) === dinoTarget,
  );
  const materialPlayer = data?.players.find(
    (player) => playerKey(player.scopeId, player.steamId) === materialTarget,
  );
  const [exporting, setExporting] = useState(false);
  const taskLabel = (kind: string) => taskLabels[kind]!;
  const [review, setReview] = useState<{
    entry: LedgerEntry;
    outcome: 'delivered' | 'failed';
  } | null>(null);
  const latestDinoGrants = new Map(data?.dinoGrants?.map((grant) => [grant.steamId, grant]));
  const latestMaterialGrants = new Map(
    data?.materialGrants?.map((grant) => [grant.steamId, grant]),
  );
  const materialQueued = () => {
    setMaterialTarget(null);
    notify(t('物资发放任务已提交。'));
    void load();
  };
  const dinoQueued = () => {
    setDinoTarget(null);
    notify(t('恐龙发放任务已提交。'));
    void load();
  };
  useEffect(() => {
    const view = tab === 0 ? 'players' : 'full';
    void load(view);
    const timer = setInterval(() => {
      if (!document.hidden && !useManagementStore.getState().loading) void load(view);
    }, 8000);
    return () => clearInterval(timer);
  }, [load, tab]);
  useEffect(() => {
    if (tab !== 0) return;
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        await refreshBalances(window.IntersectionObserver ? visible.current : undefined);
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(refresh, 3000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refreshBalances, scopeId, tab]);
  const close = useCallback(() => setDialog(null), []);
  const add = useCallback(() => setDialog({ kind: 'add' }), []);
  const handleQuery = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => search(event.target.value),
    [search],
  );
  const handleFilter = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setFilter(event.target.value),
    [setFilter],
  );
  const handleTab = useCallback((_event: React.SyntheticEvent, value: number) => setTab(value), []);
  const exportLedger = useCallback(async () => {
    setExporting(true);
    try {
      const before = new Date().toISOString();
      const entries: LedgerEntry[] = [];
      for (let page = 1; ; page++) {
        const params = new URLSearchParams({ scopeId, page: String(page), before });
        const result = await request<{ entries: LedgerEntry[]; total: number }>(
          `/management/ledger?${params}`,
        );
        entries.push(...result.entries);
        if (entries.length >= result.total || !result.entries.length) break;
      }
      const blob = new Blob([JSON.stringify({ scopeId, exportedAt: before, entries }, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'ark-ledger.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(t('流水已导出。'));
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : t('导出失败。'), 'error');
    } finally {
      setExporting(false);
    }
  }, [scopeId, notify, t]);
  const action = useCallback(
    (kind: string, player: ManagedPlayer, ban?: PlayerBan) =>
      setDialog({ kind, player, ban, requestId: createOperationId() }),
    [],
  );
  const openTask = useCallback((task: ManagementTask) => setDialog({ kind: 'resolve', task }), []);
  const cancelTask = useCallback(
    async (task: ManagementTask) => {
      try {
        await request(`/management/tasks/${task.id}/cancel`, 'POST', {});
        await load();
        notify(t('任务已取消。'));
      } catch (failure) {
        notify(failure instanceof Error ? failure.message : t('操作失败。'), 'error');
      }
    },
    [load, notify, t],
  );
  const retryBranch = useCallback(
    async (id: string) => {
      try {
        await request(`/management/branches/${id}/retry`, 'POST', {});
        await load();
      } catch (failure) {
        notify(failure instanceof Error ? failure.message : t('操作失败。'), 'error');
      }
    },
    [load, notify, t],
  );
  const save = useCallback(
    async (values: FormValues) => {
      if (!dialog) return;
      const player = dialog.player;
      if (dialog.kind === 'add' || dialog.kind === 'note')
        await request('/management/players', 'POST', {
          scopeId,
          steamId: player?.steamId ?? String(values.steamId),
          name: String(values.name ?? player?.name ?? ''),
          note: String(values.note ?? ''),
        });
      else if (dialog.kind === 'settings')
        await request('/management/settings', 'POST', {
          scopeId,
          vipGroups: String(values.groups)
            .split(/[,\n]+/)
            .map((value) => value.trim())
            .filter(Boolean),
        });
      else if (dialog.kind === 'resolve')
        await request(`/management/tasks/${dialog.task?.id}/resolve`, 'POST', {
          outcome: values.outcome,
          evidence: values.evidence,
        });
      else {
        const [task] = await request<(ManagementTask | null)[]>('/management/actions', 'POST', {
          scopeId,
          steamId: player?.steamId,
          kind: dialog.kind,
          idempotencyKey: dialog.requestId,
          reason: String(values.reason || '管理员操作'),
          ...(dialog.kind === 'coins' ? { amount: Number(values.amount) } : {}),
          ...(dialog.kind.startsWith('vip-')
            ? { group: values.group, hours: Number(values.hours) || 24 }
            : {}),
          ...(dialog.kind === 'ban'
            ? {
                ips: values.ip
                  ? player?.addresses
                      .filter((address) => address.source === 'game')
                      .map((address) => address.address)
                  : [],
                devices: values.device ? player?.devices.map((device) => device.id) : [],
                allowSharedIp: !!values.shared,
                expiresAt:
                  Number(values.duration) > 0
                    ? new Date(Date.now() + Number(values.duration) * 3600000).toISOString()
                    : null,
              }
            : {}),
          ...(dialog.kind === 'unban' ? { banId: dialog.ban?.id } : {}),
        });
        if (task?.status === 'succeeded' && dialog.kind.startsWith('vip-')) {
          await load();
          notify(t(dialog.kind === 'vip-revoke' ? 'VIP 已撤销。' : 'VIP 已更新。'));
          return;
        }
        const balance = task && applySettlement(task);
        if (typeof balance === 'number') {
          notify(t('金币已调整，结算后余额 {{balance}}。', { balance }));
          return;
        }
      }
      await load();
      notify(t('已提交，执行结果请查看任务与流水。'));
    },
    [dialog, scopeId, load, applySettlement, notify, t],
  );
  const groups = data?.settings?.vipGroups ?? [];
  const vipOptions =
    dialog?.kind === 'vip-revoke' ? (dialog.player?.vip ?? []).map(({ group }) => group) : groups;
  const fields: Field[] = !dialog
    ? []
    : dialog.kind === 'add'
      ? [
          { key: 'steamId', label: 'SteamID64', required: true },
          { key: 'name', label: '玩家名称' },
          { key: 'note', label: '备注', kind: 'textarea' },
        ]
      : dialog.kind === 'note'
        ? [
            { key: 'name', label: '玩家名称', required: true },
            { key: 'note', label: '备注', kind: 'textarea' },
          ]
        : dialog.kind === 'settings'
          ? [
              {
                key: 'groups',
                label: '允许发放的 VIP 组',
                kind: 'textarea',
                required: true,
                helper: '每行一个 VIP 等级。优先使用商店定时奖励中的等级。',
              },
            ]
          : dialog.kind === 'resolve'
            ? [
                {
                  key: 'outcome',
                  label: '核实结果',
                  kind: 'select',
                  required: true,
                  options: [
                    { value: 'succeeded', label: '已确认执行成功' },
                    { value: 'failed', label: '已确认未执行' },
                  ],
                },
                {
                  key: 'evidence',
                  label: '核实依据',
                  kind: 'textarea',
                  required: true,
                  helper: '核对游戏余额、权限或日志后填写；此操作只记录结论，不会再发金币。',
                },
              ]
            : [
                ...(dialog.kind === 'coins'
                  ? [
                      {
                        key: 'amount',
                        label: '金币变动',
                        kind: 'number' as const,
                        required: true,
                        min: -100000000,
                        max: 100000000,
                        step: '1',
                        helper: '正数发放，负数扣除。提交后直接更新平台余额。',
                      },
                    ]
                  : []),
                ...(dialog.kind.startsWith('vip-')
                  ? [
                      {
                        key: 'group',
                        label: 'VIP 等级',
                        kind: 'select' as const,
                        required: true,
                        options: vipOptions.map((group) => ({ value: group, label: group })),
                      },
                      ...(dialog.kind === 'vip-grant'
                        ? [
                            {
                              key: 'hours',
                              label: '增加时长（小时）',
                              kind: 'number' as const,
                              min: 1,
                              max: 87600,
                              required: true,
                              step: '1',
                              helper: '尚未到期的 VIP 会从原到期时间继续续期。',
                            },
                          ]
                        : []),
                    ]
                  : []),
                ...(dialog.kind === 'ban'
                  ? [
                      {
                        key: 'duration',
                        label: '封禁时长（小时，0 为永久）',
                        kind: 'number' as const,
                        min: 0,
                        max: 87600,
                        step: '1',
                      },
                      {
                        key: 'ip',
                        label: '同时封禁已验证游戏 IP',
                        kind: 'switch' as const,
                        disabled: !dialog.player?.addresses.some(
                          (address) => address.source === 'game',
                        ),
                        helper: '只对该服游戏端口添加规则。代理地址、共享 IP 需要核实。',
                      },
                      {
                        key: 'device',
                        label: '同时封禁绑定客户端设备',
                        kind: 'switch' as const,
                        disabled: !dialog.player?.devices.length,
                        helper: '只覆盖使用联机客户端的玩家，普通 Steam 直连仍可用。',
                      },
                      { key: 'shared', label: '已核实共享 IP 影响', kind: 'switch' as const },
                    ]
                  : []),
                {
                  key: 'reason',
                  label: '操作原因',
                  required: true,
                  kind: 'textarea' as const,
                },
              ];
  const initial: FormValues =
    dialog?.kind === 'add'
      ? { steamId: '', name: '', note: '' }
      : dialog?.kind === 'note'
        ? { name: dialog.player?.name ?? '', note: dialog.player?.note ?? '' }
        : dialog?.kind === 'settings'
          ? { groups: groups.join('\n') }
          : dialog?.kind === 'resolve'
            ? { outcome: 'succeeded', evidence: '' }
            : {
                amount: '100',
                group: vipOptions[0] ?? '',
                hours: '24',
                duration: '0',
                ip: false,
                device: false,
                shared: false,
                reason: '',
              };
  return (
    <>
      <PageHeading
        title="用户管理"
        description="按互通组管理玩家、金币、VIP 与封禁，保留每次操作的结果。"
        action={
          <Stack direction="row" gap={1}>
            <Button variant="contained" startIcon={<PlusIcon />} onClick={add} disabled={!scopeId}>
              {t('添加玩家')}
            </Button>
          </Stack>
        }
      />
      <ManagementScope />
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      <Tabs value={tab} onChange={handleTab} sx={{ mb: 3 }}>
        <Tab label={t('玩家档案')} />
        <Tab label={t('任务与流水')} />
        <Tab label={t('分支更新')} />
      </Tabs>
      {tab === 0 && (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} sx={{ mb: 3 }}>
            <TextField
              label={t('搜索玩家')}
              placeholder={t('名称、SteamID、IP、设备或备注')}
              value={query}
              onChange={handleQuery}
              fullWidth
            />
            <Stack direction="row" alignItems="center" gap={2}>
              <TextField
                select
                label={t('筛选')}
                value={filter}
                onChange={handleFilter}
                sx={{ minWidth: 150, flexGrow: 1 }}
              >
                {[
                  ['all', '全部玩家'],
                  ['online', '在线'],
                  ['vip', 'VIP'],
                  ['banned', '已封禁'],
                ].map(([value, label]) => (
                  <MenuItem key={value} value={value}>
                    {t(label!)}
                  </MenuItem>
                ))}
              </TextField>
              <Typography
                role="status"
                color="text.secondary"
                sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
              >
                {data && (data.players.length || (!loading && !error))
                  ? t('共 {{total}} 人', { total: data.total })
                  : '—'}
              </Typography>
            </Stack>
          </Stack>
          {balanceError && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              {t('余额刷新失败，显示上次查询结果。')} {balanceError}
            </Alert>
          )}
          {!groups.length && (
            <Alert severity="info" sx={{ mb: 3 }}>
              {t('请在商店管理的定时奖励配置中添加可发放的 VIP 权限组。')}
            </Alert>
          )}
          {!data?.players.length && loading ? (
            <Box sx={{ textAlign: 'center', py: 4 }}>
              <CircularProgress size={24} />
            </Box>
          ) : !data?.players.length ? (
            <Empty
              title="暂无玩家"
              description="地图运行后会自动采样，也可按 SteamID 添加离线玩家。"
            />
          ) : (
            <Stack gap={2} ref={list}>
              {data.players.map((player) => {
                const binding = player.qqBinding;
                const view = playerSurvivors(player);
                const { currentMapId } = view;
                const anomaly = player.lastShopAnomaly;
                const location = anomaly?.location;
                const currentMap = workspace?.instances.find((map) => map.id === currentMapId);
                const vip = player.vip.filter(
                  (entry) => !entry.expiresAt || Date.parse(entry.expiresAt) > Date.now(),
                );
                const card =
                  binding &&
                  [
                    vip.map(({ group }) => group).join('、') || '普通玩家',
                    currentMap?.name,
                    view.tribe?.name ?? (view.tribe === null ? '无部落' : undefined),
                    view.characterName,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                const grant = latestDinoGrants.get(player.steamId);
                const materialGrant = latestMaterialGrants.get(player.steamId);
                const ban = data.bans.find(
                  (item) => item.steamId === player.steamId && activeBan(item),
                );
                const economyTask = data.tasks.find(
                  (task) =>
                    task.steamId === player.steamId &&
                    ['coins', 'vip-grant', 'vip-revoke'].includes(task.kind),
                );
                return (
                  <Surface key={player.id}>
                    <Box data-player={player.steamId} sx={{ p: 3 }}>
                      <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        justifyContent="space-between"
                        gap={2}
                      >
                        <Box sx={{ minWidth: 0 }}>
                          <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
                            <Typography variant="h5">
                              {player.steamName || view.characterName || player.name}
                            </Typography>
                            <Chip
                              size="small"
                              color={player.onlineMaps.length ? 'success' : 'default'}
                              label={t(player.onlineMaps.length ? '在线' : '离线')}
                            />
                            {ban && <Chip size="small" color="error" label={t('封禁中')} />}
                          </Stack>
                          <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{ mt: 1, overflowWrap: 'anywhere' }}
                          >
                            SteamID {player.steamId}
                          </Typography>
                          <Typography variant="body2" color="text.secondary">
                            {t('最近出现')} {formatDate(player.lastSeenAt)} · {t('累计在线')}{' '}
                            {Math.floor(player.onlineSeconds / 60)} {t('分钟')}
                          </Typography>
                          <Stack spacing={0.25} sx={{ mt: 1, overflowWrap: 'anywhere' }}>
                            <Typography variant="body2" color="text.secondary">
                              {binding
                                ? [
                                    t('已绑定 QQ'),
                                    binding.groupName,
                                    binding.nickname,
                                    !binding.canUnlink && t('无解除权限'),
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')
                                : t('暂无 QQ 绑定记录')}
                            </Typography>
                            {binding && (
                              <Typography variant="body2">
                                {t('群名片参考')} {card}
                              </Typography>
                            )}
                          </Stack>
                        </Box>
                        <Box sx={{ minWidth: 140 }}>
                          <Typography variant="h4">
                            {player.balance ?? '—'}{' '}
                            <Typography component="span" variant="body2">
                              {t('金币')}
                            </Typography>
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {t('余额更新')} {formatDate(player.balanceUpdatedAt)}
                          </Typography>
                        </Box>
                      </Stack>
                      {player.survivors && (
                        <PlayerSurvivors
                          player={player}
                          view={view}
                          maps={workspace?.instances ?? []}
                        />
                      )}
                      <Stack
                        direction="row"
                        gap={1}
                        flexWrap="wrap"
                        sx={{ mt: vip.length ? 2 : 0 }}
                      >
                        {vip.map((vip) => (
                          <Chip
                            key={vip.group}
                            label={`${vip.group} · ${vip.expiresAt ? formatDate(vip.expiresAt) : t('永久')}`}
                          />
                        ))}
                      </Stack>
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ mt: 2, overflowWrap: 'anywhere' }}
                      >
                        IP:{' '}
                        {player.addresses
                          .map(
                            (address) =>
                              `${address.address} (${t(address.source === 'game' ? '游戏实测' : '客户端')})`,
                          )
                          .join(', ') || t('未采集')}
                        <br />
                        {t('客户端设备')}:{' '}
                        {player.devices.map((device) => device.id.slice(0, 16) + '…').join(', ') ||
                          t('未绑定')}
                        {anomaly && location && (
                          <>
                            <br />
                            {t('最近商城异常地图')}: {location.name || location.id}
                            {location.mapLabel &&
                              location.mapLabel !== location.name &&
                              ` · ${location.mapLabel}`}
                            {location.gamePort && ` · ${location.gamePort}`} ·{' '}
                            {formatDate(anomaly.occurredAt)}
                          </>
                        )}
                      </Typography>
                      {player.note && (
                        <Typography sx={{ mt: 1, whiteSpace: 'pre-wrap' }}>
                          {player.note}
                        </Typography>
                      )}
                      <Divider sx={{ my: 2 }} />
                      <Stack direction="row" gap={1} flexWrap="wrap">
                        {['coins', 'vip-grant', 'vip-revoke'].map((kind) => (
                          <Button
                            size="small"
                            key={kind}
                            disabled={
                              (kind === 'vip-grant' && !groups.length) ||
                              (kind === 'vip-revoke' && !player.vip.length)
                            }
                            onClick={() => action(kind, player)}
                          >
                            {t(taskLabel(kind))}
                          </Button>
                        ))}
                        <Button size="small" onClick={() => action('note', player)}>
                          {t('备注')}
                        </Button>
                        <Button
                          size="small"
                          color="error"
                          disabled={!binding?.canUnlink}
                          onClick={() => setUnlinking(player)}
                        >
                          {t('解除 QQ 绑定')}
                        </Button>
                        {data.dinoGrants && (
                          <Button
                            size="small"
                            onClick={() => setDinoTarget(playerKey(player.scopeId, player.steamId))}
                          >
                            {t('添加恐龙')}
                          </Button>
                        )}
                        {data.materialGrants && (
                          <Button
                            size="small"
                            onClick={() =>
                              setMaterialTarget(playerKey(player.scopeId, player.steamId))
                            }
                          >
                            {t('添加物资')}
                          </Button>
                        )}
                        <Button
                          size="small"
                          color={ban ? 'primary' : 'error'}
                          onClick={() => action(ban ? 'unban' : 'ban', player, ban)}
                        >
                          {t(ban ? '解除封禁' : '封禁用户')}
                        </Button>
                      </Stack>
                      {grant && (
                        <Typography
                          role="status"
                          variant="body2"
                          color={
                            grant.status === 'failed' || grant.status === 'uncertain'
                              ? 'error'
                              : 'text.secondary'
                          }
                          sx={{ mt: 1 }}
                        >
                          {getDinoGrantSpecies(grant.speciesId)?.name ?? grant.speciesId} · Lv.
                          {grant.level} ·{' '}
                          {t(
                            grant.outcome
                              ? dinoGrantResultLabel(grant.outcome, grant.mode)
                              : grant.status === 'queued' && !player.onlineMaps.length
                                ? '等待玩家上线'
                                : states[grant.status]!,
                          )}
                        </Typography>
                      )}
                      {materialGrant && (
                        <MaterialReceipt
                          grant={materialGrant}
                          online={!!player.onlineMaps.length}
                        />
                      )}
                      {economyTask && (
                        <Typography
                          role="status"
                          variant="body2"
                          color={economyTask.error ? 'error' : 'text.secondary'}
                          sx={{ mt: 1, overflowWrap: 'anywhere' }}
                        >
                          {t(taskLabel(economyTask.kind))} · {t(states[economyTask.status]!)} ·{' '}
                          {formatDate(economyTask.completedAt ?? economyTask.createdAt)}
                          {economyTask.error && ` · ${economyTask.error}`}
                        </Typography>
                      )}
                    </Box>
                  </Surface>
                );
              })}
            </Stack>
          )}
          {hasMore && (
            <Box ref={more} sx={{ mt: 2, textAlign: 'center' }}>
              <Button
                disabled={loading}
                onClick={() => void loadMore()}
                startIcon={loadingMore ? <CircularProgress size={16} /> : undefined}
              >
                {t(loadingMore ? '加载中…' : error ? '重试' : '加载更多')}
              </Button>
            </Box>
          )}
        </>
      )}
      {tab === 1 && (
        <Stack gap={3}>
          <Button
            sx={{ alignSelf: 'flex-start' }}
            disabled={exporting || !scopeId}
            onClick={() => void exportLedger()}
          >
            {t(exporting ? '正在导出…' : '导出本组完整流水')}
          </Button>
          <Alert severity="info">
            {t('等待交付超过 2 分钟或结果未知的订单可以人工核实。请先核对游戏日志。')}
          </Alert>
          {data?.platformReview?.map((entry) => (
            <Alert key={entry.id} severity="warning">
              <Stack gap={1}>
                <Typography>
                  {t('待核实')} · {t(taskLabels[entry.kind] ?? entry.kind)} ·{' '}
                  {String(entry.detail.product)} × {String(entry.detail.quantity)} ·{' '}
                  {Math.abs(Number(entry.detail.price))} {t('金币')}
                </Typography>
                <Typography variant="caption" sx={{ overflowWrap: 'anywhere' }}>
                  {formatDate(entry.createdAt)} · SteamID {entry.steamId} · {entry.id}
                </Typography>
                <Stack direction="row" flexWrap="wrap">
                  <Button onClick={() => setReview({ entry, outcome: 'delivered' })}>
                    {t(
                      entry.kind === 'platform-courier-send'
                        ? '已扣物品，确认寄出'
                        : entry.kind === 'platform-sell'
                          ? '已收回物资，发放金币'
                          : '已发货，完成结算',
                    )}
                  </Button>
                  <Button color="error" onClick={() => setReview({ entry, outcome: 'failed' })}>
                    {t(
                      entry.kind === 'platform-courier-send'
                        ? '未扣物品，退回运费'
                        : entry.kind === 'platform-courier-claim'
                          ? '未收到，恢复待领取'
                          : entry.kind === 'platform-sell'
                            ? '未收回物资，取消出售'
                            : '未发货，退回金币或次数',
                    )}
                  </Button>
                </Stack>
              </Stack>
            </Alert>
          ))}
          <Surface>
            <Box sx={{ p: 3 }}>
              <Typography variant="h5" sx={{ mb: 2 }}>
                {t('最近管理任务')}
              </Typography>
              <Stack gap={2}>
                {data?.tasks.map((task) => (
                  <Box key={task.id} sx={{ borderBottom: 1, borderColor: 'divider', pb: 2 }}>
                    <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
                      <Typography fontWeight={650}>{t(taskLabel(task.kind))}</Typography>
                      <Chip
                        size="small"
                        color={
                          task.status === 'succeeded'
                            ? 'success'
                            : ['failed', 'uncertain'].includes(task.status)
                              ? 'error'
                              : 'default'
                        }
                        label={t(states[task.status]!)}
                      />
                      <Typography variant="caption">
                        {formatDate(task.createdAt)} · {task.steamId ?? task.instanceId.slice(0, 8)}
                      </Typography>
                    </Stack>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      sx={{ mt: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                    >
                      {task.error || task.progress}
                    </Typography>
                    {task.result && (
                      <Typography
                        component="pre"
                        variant="caption"
                        sx={{
                          whiteSpace: 'pre-wrap',
                          overflowWrap: 'anywhere',
                          maxHeight: 180,
                          overflow: 'auto',
                        }}
                      >
                        {JSON.stringify(task.result, null, 2)}
                      </Typography>
                    )}
                    {task.status === 'uncertain' && (
                      <Button size="small" onClick={() => openTask(task)}>
                        {t('核实结果')}
                      </Button>
                    )}
                    {task.status === 'queued' && !['ban', 'unban'].includes(task.kind) && (
                      <Button size="small" onClick={() => void cancelTask(task)}>
                        {t('取消任务')}
                      </Button>
                    )}
                  </Box>
                ))}
              </Stack>
            </Box>
          </Surface>
          <Surface>
            <Box sx={{ p: 3 }}>
              <Typography variant="h5" sx={{ mb: 2 }}>
                {t('最近流水（最多 200 条）')}
              </Typography>
              {data?.ledger.map((entry) => (
                <Box key={entry.id} sx={{ py: 2, borderBottom: 1, borderColor: 'divider' }}>
                  <Typography variant="body2">
                    {formatDate(entry.createdAt)} · {entry.steamId ?? '—'} ·{' '}
                    {t(taskLabels[entry.kind] ?? entry.kind)} ·{' '}
                    {t(states[entry.status] ?? entry.status)}
                  </Typography>
                  <Typography
                    component="pre"
                    variant="caption"
                    sx={{
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                      maxHeight: 200,
                      overflow: 'auto',
                    }}
                  >
                    {JSON.stringify(entry.detail, null, 2)}
                  </Typography>
                </Box>
              ))}
            </Box>
          </Surface>
        </Stack>
      )}
      {tab === 2 && (
        <Stack gap={2}>
          <Alert severity="info">
            {t(
              '每 15 分钟检查 Steam 分支。开启自动更新的互通组会先全组停服，再备份、更新并恢复此前运行的地图；失败后暂停并等待处理。',
            )}
          </Alert>
          {data?.rollouts.map((rollout) => (
            <Surface key={rollout.id}>
              <Box sx={{ p: 3 }}>
                <Typography variant="h6">
                  Build {rollout.buildId} ·{' '}
                  {t(
                    {
                      stopping: '停服中',
                      updating: '备份更新中',
                      starting: '恢复启动中',
                      succeeded: '更新完成',
                      failed: '更新失败',
                    }[rollout.phase],
                  )}
                </Typography>
                <Typography color="text.secondary">
                  {formatDate(rollout.updatedAt)} {rollout.error}
                </Typography>
                {rollout.phase === 'failed' && (
                  <Button onClick={() => void retryBranch(rollout.id)}>{t('重试组内更新')}</Button>
                )}
              </Box>
            </Surface>
          ))}
        </Stack>
      )}
      {dinoPlayer?.scopeId === scopeId && data?.dinoGrants && (
        <DinoGrantDialog
          key={dinoPlayer.id}
          player={dinoPlayer}
          installed={Boolean(data.dinoGrantPluginInstalled)}
          onClose={() => setDinoTarget(null)}
          onQueued={dinoQueued}
        />
      )}
      {materialPlayer?.scopeId === scopeId && data?.materialGrants && (
        <MaterialGrantDialog
          key={materialPlayer.id}
          player={materialPlayer}
          installed={Boolean(data.dinoGrantPluginInstalled)}
          onClose={() => setMaterialTarget(null)}
          onQueued={materialQueued}
        />
      )}
      {dialog && (
        <FormDialog
          title={
            dialog.kind === 'add'
              ? '添加玩家'
              : dialog.kind === 'note'
                ? '编辑玩家'
                : dialog.kind === 'settings'
                  ? 'VIP 设置'
                  : dialog.kind === 'resolve'
                    ? '核实未知结果'
                    : taskLabel(dialog.kind)
          }
          description={
            dialog.player
              ? [
                  dialog.player.name,
                  dialog.player.steamId,
                  dialog.kind === 'coins' &&
                    t('当前余额 {{balance}}', {
                      balance:
                        data?.players.find((p) => p.id === dialog.player!.id)?.balance ?? '—',
                    }),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : undefined
          }
          fields={fields}
          initial={initial}
          onClose={close}
          onSubmit={save}
          submitLabel="提交"
        />
      )}
      {review && (
        <ConfirmDialog
          title={review.outcome === 'delivered' ? '确认交付并结算' : '确认取消订单'}
          destructive
          message={
            t('请核对游戏日志，确认后无法重复处理。') +
            ' ' +
            String(review.entry.detail.product) +
            ' · SteamID ' +
            review.entry.steamId
          }
          onClose={() => setReview(null)}
          onConfirm={async () => {
            await request('/management/platform/' + review.entry.id + '/review', 'POST', {
              scopeId: review.entry.scopeId,
              outcome: review.outcome,
            });
            setReview(null);
            await load();
            notify(t('已处理订单。'));
          }}
        />
      )}
      {unlinking && (
        <ConfirmDialog
          title="解除 QQ 绑定"
          message={`确认解除 ${unlinking.name} · ${unlinking.steamId} 的 QQ 绑定和群指令管理员权限？`}
          destructive
          onClose={() => setUnlinking(null)}
          onConfirm={async () => {
            await request(
              `/management/players/${unlinking.steamId}/qq-binding?scopeId=${encodeURIComponent(unlinking.scopeId)}`,
              'DELETE',
            );
            await load();
            notify(t('已解除 QQ 绑定。'));
          }}
        />
      )}
    </>
  );
}
