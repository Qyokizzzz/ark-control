import { useCallback, useState, useEffect } from 'react';
import { Link } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import {
  ArrowRightIcon,
  GearSixIcon,
  LinkIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  StopIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { activeMapStart, effectiveGameConfig, instanceTarget } from '@ark-control/common';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan, useWorkspaceSelection } from '@/store/workspace-selection';
import {
  Empty,
  InstanceActions,
  MapArt,
  PageHeading,
  Status,
  Surface,
  matches,
} from '@/components';
import { NewInstanceDialog } from '@/components';
import ChangeClusterDialog from '@/components/ChangeClusterDialog';
import { groupInstances, selectedGroup } from './instance-groups';
import BulkMapActionsDialog from '@/components/BulkMapActionsDialog';

function publicEndpoint(address: string, queryPort: number) {
  const raw = address
    .trim()
    .replace(/^[a-z][a-z\d+.-]*:\/\//iu, '')
    .replace(/\/.*$/u, '');
  if (!raw) return null;
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/u.exec(raw);
  if (bracketed) return `[${bracketed[1]}]:${queryPort}`;
  const hostWithPort = /^([^:]+):\d{1,5}$/u.exec(raw);
  const host = hostWithPort?.[1] ?? raw;
  return host.includes(':') ? `[${host}]:${queryPort}` : `${host}:${queryPort}`;
}

export default function Instances() {
  const { t } = useTranslation();
  const data = useWorkspaceStore((state) => state.data);
  const query = useWorkspaceStore((state) => state.query);
  const can = useWorkspaceCan();
  const space = useWorkspaceSelection((state) => state.active);
  const canConfigureClusters = (
    ['maps.configure', 'clusters.admin-password', 'plugins.install'] as const
  ).some(
    (permission) =>
      can(permission) ||
      space?.grants.some(
        ({ scope }) =>
          scope.kind === 'cluster' && can(permission, { kind: 'cluster', clusterId: scope.id }),
      ) ||
      (permission === 'plugins.install' &&
        data?.instances.some((map) => map.clusterId && can(permission, instanceTarget(map)))),
  );
  const canCreate = data?.hosts.some((host) =>
    can('maps.create', { kind: 'host', hostId: host.id }),
  );
  const [create, setCreate] = useState(false);
  const [bulk, setBulk] = useState<{ mode: 'start' | 'stop'; group: string } | null>(null);
  const accountId = useWorkspaceSelection((state) => state.accountId);
  const preferenceKey = 'ark-map-group:' + accountId + ':' + space?.id;
  const groups = groupInstances(data?.instances ?? []);
  const [preferred, selectGroup] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(preferenceKey) ?? groups[0]?.id ?? null;
    } catch {
      return groups[0]?.id ?? null;
    }
  });
  const active = selectedGroup(groups, preferred);
  const groupId = active?.id;
  // Pin the first available group when the initial snapshot arrives or a group disappears.
  if (groupId !== undefined && preferred !== groupId) selectGroup(groupId);
  const groupName = groupId || t('独立地图');
  const ordered = active?.maps ?? [];
  const showDestination = (id: string) => {
    useWorkspaceStore.getState().setQuery('');
    selectGroup(id);
  };
  useEffect(() => {
    if (groupId === undefined) return;
    try {
      sessionStorage.setItem(preferenceKey, groupId);
    } catch {
      /* Storage may be disabled. */
    }
  }, [groupId, preferenceKey]);
  const setBulkMode = (mode: 'start' | 'stop') => {
    if (active) setBulk({ mode, group: active.id });
  };
  const canStart = ordered.some(
    (map) => can('maps.start', instanceTarget(map)) || can('maps.restart', instanceTarget(map)),
  );
  const canStop = ordered.some((map) => can('maps.stop', instanceTarget(map)));
  const startJobs = new Map(data?.mapStarts?.filter(activeMapStart).map((job) => [job.id, job]));
  const [changingCluster, setChangingCluster] = useState<string | null>(null);
  const [addressGroup, setAddressGroup] = useState<string | null>(null);
  const handleCreateClick = useCallback(() => setCreate(true), []);
  const instances = ordered.filter((item) =>
    matches(query, item.name, item.mapLabel, item.clusterId),
  );
  const runningInstances = ordered.filter((item) => item.status === 'running');
  const clusterMap = ordered.find((instance) => instance.id === changingCluster);
  return (
    <>
      <PageHeading
        title={t('地图管理')}
        description="按互通组查看地图、查询地址和批量管理启停。"
        action={
          <Stack direction="row" gap={1} flexWrap="wrap">
            {canConfigureClusters && (
              <Button
                component={Link}
                to={
                  groupId
                    ? '/instances/clusters?group=' + encodeURIComponent(groupId)
                    : '/instances/clusters'
                }
                variant="outlined"
                color="inherit"
                startIcon={<GearSixIcon size={18} />}
              >
                {t('互通组设置')}
              </Button>
            )}
            <Button
              component={Link}
              to={
                groupId
                  ? '/instances/plugins?scopeId=' + encodeURIComponent('cluster:' + groupId)
                  : '/instances/plugins'
              }
              variant="outlined"
              color="inherit"
              startIcon={<PlugIcon size={18} />}
            >
              {t('服务端插件')}
            </Button>
            {canCreate && (
              <Button
                variant="contained"
                startIcon={<PlusIcon size={18} />}
                onClick={handleCreateClick}
                disabled={!data?.hosts.length}
              >
                {t('新建地图')}
              </Button>
            )}
          </Stack>
        }
      />
      {active && (
        <Stack
          direction="row"
          alignItems="center"
          gap={2}
          justifyContent="space-between"
          flexWrap="wrap"
          sx={{ mb: 3 }}
        >
          <Stack
            direction="row"
            alignItems="center"
            gap={2}
            sx={{ width: { xs: '100%', sm: 'auto' }, minWidth: 0 }}
          >
            <TextField
              select
              size="small"
              label={t('互通组')}
              value={'group:' + active.id}
              onChange={(event) => selectGroup(event.target.value.slice(6))}
              sx={{ width: { xs: 'auto', sm: 260 }, flex: { xs: 1, sm: 'none' }, minWidth: 0 }}
            >
              {groups.map((group) => (
                <MenuItem key={'group:' + group.id} value={'group:' + group.id}>
                  {group.id || t('独立地图')} ·{' '}
                  {t('{{count}} 张地图', { count: group.maps.length })}
                </MenuItem>
              ))}
            </TextField>
            <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
              {t('运行中 {{count}} / {{total}}', {
                count: runningInstances.length,
                total: ordered.length,
              })}
            </Typography>
          </Stack>
          <Stack direction="row" flexWrap="wrap" gap={1}>
            <Button
              variant="outlined"
              color="inherit"
              startIcon={<LinkIcon size={18} />}
              onClick={() => setAddressGroup(active.id)}
            >
              {t('查看地址')}
            </Button>
            {canStart && (
              <Button
                variant="outlined"
                startIcon={<PlayIcon size={18} />}
                onClick={() => setBulkMode('start')}
              >
                {t('一键启动/重启')}
              </Button>
            )}
            {canStop && (
              <Button
                variant="outlined"
                color="error"
                startIcon={<StopIcon size={18} />}
                onClick={() => setBulkMode('stop')}
              >
                {t('一键关闭')}
              </Button>
            )}
          </Stack>
        </Stack>
      )}
      {instances.length ? (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr', xl: 'repeat(3, 1fr)' },
            gap: 3,
          }}
        >
          {instances.map((instance) => (
            <Surface
              key={instance.id}
              role="region"
              aria-label={`地图 ${instance.name}`}
              sx={{ p: 3 }}
            >
              <Stack direction="row" justifyContent="space-between" sx={{ mb: 3 }}>
                <MapArt map={instance.map} size={64} />
                {startJobs.get(instance.id)?.status === 'queued' ? (
                  <Chip size="small" label={t('排队中')} />
                ) : (
                  <Status value={instance.status} />
                )}
              </Stack>
              <Typography variant="h4" sx={{ mb: 1 }}>
                {instance.name}
              </Typography>
              <Typography color="text.secondary" sx={{ mb: 3 }}>
                {instance.mapLabel} ·{' '}
                {data?.hosts.find((host) => host.id === instance.hostId)?.name}
              </Typography>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                gap={1}
                sx={{ mb: 2 }}
              >
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ overflowWrap: 'anywhere' }}
                >
                  {instance.clusterId || t('独立地图')}
                </Typography>
                {can('maps.configure', instanceTarget(instance)) && (
                  <span
                    title={
                      instance.status !== 'stopped' || instance.pid ? t('请先停止地图') : undefined
                    }
                  >
                    <Button
                      size="small"
                      disabled={instance.status !== 'stopped' || !!instance.pid}
                      onClick={() => setChangingCluster(instance.id)}
                    >
                      {t('变更互通组')}
                    </Button>
                  </span>
                )}
              </Stack>
              <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2, mb: 3 }}>
                {[
                  ['CPU', `${instance.cpuPercent.toFixed(1)}%`],
                  ['内存', `${(instance.memoryMb / 1024).toFixed(1)} GB`],
                  ['玩家上限', effectiveGameConfig(instance.config).maxPlayers],
                  ['游戏端口', instance.gamePort],
                ].map(([label, value]) => (
                  <Box key={label}>
                    <Typography variant="caption" color="text.secondary">
                      {t(String(label))}
                    </Typography>
                    <Typography sx={{ mt: 0.5 }}>{value}</Typography>
                  </Box>
                ))}
              </Box>
              <Box sx={{ mb: 2 }}>
                <InstanceActions instance={instance} />
              </Box>
              <Button
                fullWidth
                component={Link}
                to={`/instances/${instance.id}`}
                variant="outlined"
                color="inherit"
                endIcon={<ArrowRightIcon size={16} />}
              >
                管理地图
              </Button>
            </Surface>
          ))}
        </Box>
      ) : (
        <Surface>
          <Empty
            title={t(query ? '未找到匹配结果' : '尚无地图实例')}
            description={
              query && active
                ? t('请更换搜索词或切换互通组。')
                : t('选择在线主机，创建你的第一张地图。')
            }
            action={
              query && active ? (
                <Button onClick={() => useWorkspaceStore.getState().setQuery('')}>
                  {t('清除搜索')}
                </Button>
              ) : !data?.hosts.length ? (
                <Button component={Link} to="/hosts" variant="contained">
                  {t('添加主机')}
                </Button>
              ) : (
                canCreate && (
                  <Button variant="contained" onClick={handleCreateClick}>
                    {t('新建地图')}
                  </Button>
                )
              )
            }
          />
        </Surface>
      )}
      {create && (
        <NewInstanceDialog
          initialClusterId={groupId}
          onCreated={showDestination}
          onClose={() => setCreate(false)}
        />
      )}
      {bulk && bulk.group === groupId && (
        <BulkMapActionsDialog
          mode={bulk.mode}
          instances={ordered}
          groupName={groupName}
          onClose={() => setBulk(null)}
        />
      )}
      {clusterMap && (
        <ChangeClusterDialog
          instance={clusterMap}
          onChanged={showDestination}
          onClose={() => setChangingCluster(null)}
        />
      )}
      <Dialog
        open={addressGroup !== null && addressGroup === groupId}
        onClose={() => setAddressGroup(null)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>
          {t('已启动地图地址')} · {groupName}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <Typography color="text.secondary">
              {t('仅显示运行中的地图。地址取自主机管理填写的服务器 IP，端口为该地图的查询端口。')}
            </Typography>
            {runningInstances.length ? (
              runningInstances.map((instance) => {
                const config = effectiveGameConfig(instance.config);
                const host = data?.hosts.find((item) => item.id === instance.hostId);
                const endpoint = publicEndpoint(host?.address ?? '', instance.queryPort);
                return (
                  <Box
                    key={instance.id}
                    sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2 }}
                  >
                    <Stack spacing={0.75}>
                      <Typography variant="h6">{config.sessionName}</Typography>
                      <Typography color="text.secondary">
                        {instance.mapLabel} · {config.pve ? 'PVE' : 'PVP'} ·{' '}
                        {host?.name ?? t('已移除主机')}
                      </Typography>
                      <Typography sx={{ fontFamily: 'monospace', fontWeight: 700 }}>
                        {endpoint ?? t('主机未填写服务器 IP')}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {t('查询端口')}：{instance.queryPort}
                      </Typography>
                    </Stack>
                  </Box>
                );
              })
            ) : (
              <Alert severity="info">{t('暂无正在运行的地图。')}</Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAddressGroup(null)}>{t('关闭')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
