import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  Divider,
  LinearProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { ArrowUpRightIcon, PlugIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { instanceTarget, MAP_PERFORMANCE_FEATURE, PERFORMANCE_PLUGIN } from '@ark-control/common';
import type {
  ApiEnvelope,
  Host,
  Instance,
  PerformanceSample,
  PerformanceReport,
} from '@ark-control/common';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';
import { http } from '@/api';
import { Empty, matches, MapArt, PageHeading, Status, Surface } from '@/components';
import { clock, cpuFrameMs, metrics, scopeTotals } from './performance-metrics';
import PerformanceTrend from './PerformanceTrend';

function usePerformance(id?: string) {
  const [state, setState] = useState<{ id: string; data?: PerformanceReport; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const result = await http.get<ApiEnvelope<PerformanceReport>>('/performance/' + id, {
          signal: controller.signal,
          timeout: 10000,
        });
        if (!controller.signal.aborted) setState({ id, data: result.data.data });
      } catch (error) {
        if (!controller.signal.aborted)
          setState({ id, error: error instanceof Error ? error.message : '加载失败。' });
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 6000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [id]);
  return state?.id === id ? state : undefined;
}

function currentSample(map: Instance, host: Host | undefined, report?: PerformanceReport) {
  if (host && host.status !== 'online') return;
  const sample = report?.latest[map.id];
  return map.status === 'running' && sample?.pid === map.pid ? sample : undefined;
}

function missingReason(map: Instance, host: Host | undefined, stale: boolean) {
  if (host && host.status !== 'online') return '主机离线，无法接收样本。';
  if (map.status !== 'running') return '地图运行后开始采样。';
  if (host?.platform === 'linux') return '性能分析插件仅支持 Windows 版 ASE。';
  if (host?.features && !host.features.includes(MAP_PERFORMANCE_FEATURE))
    return '请更新主机助手，以接收性能样本。';
  if (map.plugins && !map.plugins.installed.includes(PERFORMANCE_PLUGIN))
    return '请在服务端插件中上传 ArkControlPerformance 压缩包，安装到此地图后重新启动。';
  if (
    map.plugins?.pid === map.pid &&
    map.plugins?.loaded &&
    !map.plugins.loaded.includes(PERFORMANCE_PLUGIN)
  )
    return '未检测到性能分析插件加载，请检查 ArkApi 日志。';
  return stale
    ? '采样已中断，请检查插件和主机助手。'
    : '等待首个样本，请确认已安装并加载性能分析插件。';
}

function SampleSummary({ sample }: { sample: PerformanceSample }) {
  const { t } = useTranslation();
  const cpu = cpuFrameMs(sample);
  return (
    <>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr 1fr', lg: 'repeat(4,1fr)' },
          gap: 2,
        }}
      >
        {(['fps', 'p95Ms', 'threadCpuPercent', 'slowFrames'] as const).map((key) => {
          const [name, unit] = metrics[key];
          return (
            <Box key={key}>
              <Typography color="text.secondary" variant="body2">
                {t(name)}
              </Typography>
              <Typography
                variant="h3"
                sx={{
                  mt: 0.75,
                  color:
                    key === 'fps'
                      ? 'primary.main'
                      : key === 'slowFrames' && sample.slowFrames
                        ? 'warning.main'
                        : 'text.primary',
                }}
              >
                {sample[key]?.toFixed(key === 'slowFrames' ? 0 : 1) ?? '—'}
                {sample[key] != null && (
                  <Typography
                    component="span"
                    variant="body2"
                    color="text.secondary"
                    sx={{ ml: 0.5 }}
                  >
                    {unit}
                  </Typography>
                )}
              </Typography>
            </Box>
          );
        })}
      </Box>
      <Stack direction="row" columnGap={2.5} rowGap={1} flexWrap="wrap">
        {(['avgMs', 'p99Ms', 'maxMs'] as const).map((key) => (
          <Typography key={key} variant="body2">
            <Box component="span" color="text.secondary" sx={{ mr: 1 }}>
              {t(metrics[key][0])}
            </Box>
            {sample[key].toFixed(1)} ms
          </Typography>
        ))}
        <Typography variant="body2">
          <Box component="span" color="text.secondary" sx={{ mr: 1 }}>
            {t('每帧主线程 CPU 时间')}
          </Box>
          {cpu === null ? '—' : cpu.toFixed(1) + ' ms'}
        </Typography>
      </Stack>
      <Typography color="text.secondary" variant="body2">
        {t(
          '本次 {{seconds}} 秒，共 {{frames}} 帧。慢帧指间隔 ≥ 100 ms 的帧。帧间隔包含等待，CPU 时间仅统计实际运算。',
          { seconds: (sample.windowMs / 1000).toFixed(1), frames: sample.frames },
        )}
      </Typography>
    </>
  );
}

function ScopePanel({ history }: { history: PerformanceSample[] }) {
  const { t } = useTranslation();
  const rows = scopeTotals(history);
  const names = { gameMode: t('游戏模式'), gameState: t('游戏状态'), saveWorld: t('存档调用') };
  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography variant="h5" sx={{ mb: 1 }}>
        {t('任务计时')}
      </Typography>
      {rows.length > 0 && (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, auto)',
            overflowX: 'auto',
            gap: 1.5,
            py: 1,
            mb: 1,
            whiteSpace: 'nowrap',
            textAlign: 'right',
          }}
        >
          {['任务', '调用次数', '累计耗时', '单次最长'].map((label, i) => (
            <Typography
              key={label}
              color="text.secondary"
              variant="body2"
              sx={{ textAlign: i ? 'right' : 'left' }}
            >
              {t(label)}
            </Typography>
          ))}
          {rows.flatMap(({ key, calls, totalMs, maxMs }) => [
            <Box key={key} sx={{ textAlign: 'left' }}>
              {names[key]}
              <Typography variant="caption" display="block" color="text.secondary">
                {
                  {
                    gameMode: 'GameMode.Tick',
                    gameState: 'GameState.Tick',
                    saveWorld: 'SaveWorld',
                  }[key]
                }
              </Typography>
            </Box>,
            <Typography key={key + 'calls'}>{calls}</Typography>,
            <Typography key={key + 'total'}>{totalMs.toFixed(2)} ms</Typography>,
            <Typography key={key + 'max'}>{maxMs.toFixed(2)} ms</Typography>,
          ])}
        </Box>
      )}
      <Typography color="text.secondary" variant="body2">
        {rows.length
          ? t(
              '统计最近 15 分钟收到的诊断样本。各项可能重叠，不能相加作为整帧耗时。存档仅统计函数调用，不含后续异步写盘。',
            )
          : t('基础版不记录函数耗时。仅在测试地图安装 Diagnostic 诊断版后查看任务计时。')}
      </Typography>
    </Surface>
  );
}

export default function Performance() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const data = useWorkspaceStore((state) => state.data);
  const query = useWorkspaceStore((state) => state.query);
  const can = useWorkspaceCan();
  const hosts = new Map(data?.hosts.map((host) => [host.id, host]));
  const maps = (data?.instances ?? [])
    .filter(
      (map) =>
        can('maps.read', instanceTarget(map)) &&
        matches(query, map.name, map.mapLabel, map.clusterId, hosts.get(map.hostId)?.name),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const selected =
    maps.find((map) => map.id === params.get('map')) ??
    maps.find((map) => map.status === 'running') ??
    maps[0];
  const result = usePerformance(selected?.id);
  if (!selected)
    return (
      <Surface>
        <Empty title={t('暂无可监控的地图')} description={t('请检查搜索条件及查看地图权限。')} />
      </Surface>
    );
  const host = hosts.get(selected.hostId);
  const history = result?.data?.history ?? [];
  const sample = currentSample(selected, host, result?.data);
  const showResources =
    selected.status === 'running' && (!host || host.status === 'online') && !!selected.pid;
  const cpu =
    sample?.processCpuPercent ??
    (showResources && selected.memoryMb > 0 ? selected.cpuPercent : null);
  const choose = (map: string) => setParams({ map }, { replace: true });
  return (
    <>
      <PageHeading
        title={t('性能监控')}
        description={t('查看各地图的服务端帧率、主线程负载和卡顿情况。页面每 6 秒获取一次数据。')}
        action={
          can('plugins.install', instanceTarget(selected)) && (
            <Button
              component={Link}
              to="/instances/plugins"
              variant="outlined"
              color="inherit"
              startIcon={<PlugIcon size={18} />}
            >
              {t('服务端插件')}
            </Button>
          )
        }
      />
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(250px,27%) minmax(0,1fr)' },
          gap: { xs: 2, md: 3 },
          alignItems: 'start',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <TextField
          select
          value={selected.id}
          label={t('选择地图')}
          sx={{ display: { md: 'none' } }}
          onChange={(event) => choose(event.target.value)}
        >
          {maps.map((map) => {
            const fps = currentSample(map, hosts.get(map.hostId), result?.data)?.fps;
            return (
              <MenuItem key={map.id} value={map.id}>
                {map.name} · {hosts.get(map.hostId)?.name} · {map.gamePort}
                {fps !== undefined ? ' · ' + fps.toFixed(1) + ' FPS' : ''}
              </MenuItem>
            );
          })}
        </TextField>
        <Surface
          sx={{
            display: { xs: 'none', md: 'block' },
            p: 1,
            maxHeight: '75vh',
            overflowY: 'auto',
            scrollbarWidth: 'thin',
          }}
        >
          {maps.map((map) => {
            const live = currentSample(map, hosts.get(map.hostId), result?.data);
            const active = map.id === selected.id;
            return (
              <ButtonBase
                key={map.id}
                onClick={() => choose(map.id)}
                aria-pressed={active}
                sx={{
                  p: 1.5,
                  width: '100%',
                  justifyContent: 'space-between',
                  gap: 1.5,
                  textAlign: 'left',
                  borderRadius: 2,
                  bgcolor: (theme) =>
                    active ? alpha(theme.palette.primary.main, 0.09) : undefined,
                  '&:hover': { bgcolor: 'action.hover' },
                }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography
                    noWrap
                    fontWeight={600}
                    color={active ? 'primary.main' : 'text.primary'}
                  >
                    {map.name}
                  </Typography>
                  <Typography noWrap variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    {hosts.get(map.hostId)?.name} · {map.gamePort}
                  </Typography>
                </Box>
                {live ? (
                  <Typography variant="body2" sx={{ flexShrink: 0 }}>
                    {live.fps.toFixed(1)} FPS
                  </Typography>
                ) : (
                  <Status value={map.status} />
                )}
              </ButtonBase>
            );
          })}
        </Surface>
        <Stack gap={2.5}>
          <Surface sx={{ p: { xs: 2, sm: 3 } }}>
            <Stack gap={2.5}>
              <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1.5}>
                <MapArt map={selected.map} size={44} />
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
                    <Typography variant="h4" sx={{ overflowWrap: 'anywhere' }}>
                      {selected.name}
                    </Typography>
                    <Status value={selected.status} />
                  </Stack>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mt: 0.5, overflowWrap: 'anywhere' }}
                  >
                    {[selected.mapLabel, host?.name, selected.clusterId]
                      .filter(Boolean)
                      .join(' · ')}
                  </Typography>
                </Box>
                <Button
                  component={Link}
                  to={'/instances/' + selected.id}
                  size="small"
                  endIcon={<ArrowUpRightIcon size={16} />}
                >
                  {t('地图详情')}
                </Button>
              </Stack>
              <Divider />
              {!result ? (
                <LinearProgress />
              ) : result.error ? (
                <Alert severity="warning">{result.error}</Alert>
              ) : sample ? (
                <SampleSummary sample={sample} />
              ) : (
                <Alert severity="info">
                  {t(missingReason(selected, host, history.length > 0))}
                </Alert>
              )}
              {showResources && (
                <Stack gap={1}>
                  <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
                    <Chip variant="outlined" label={'PID ' + selected.pid} />
                    <Chip
                      variant="outlined"
                      label={t('地图进程 CPU') + ' ' + (cpu === null ? '—' : cpu.toFixed(1) + '%')}
                    />
                    <Chip
                      variant="outlined"
                      label={
                        t('内存') +
                        ' ' +
                        (selected.memoryMb > 0
                          ? (selected.memoryMb / 1024).toFixed(2) + ' GB'
                          : '—')
                      }
                    />
                    {sample && (
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ ml: { sm: 'auto' } }}
                      >
                        {t('样本接收时间')} {clock.format(sample.receivedAtMs)}
                      </Typography>
                    )}
                  </Stack>
                  <Typography variant="body2" color="text.secondary">
                    {t('CPU 以单个逻辑核为 100%，地图进程包含所有线程。')}
                  </Typography>
                </Stack>
              )}
            </Stack>
          </Surface>
          {history.length > 0 && (
            <>
              <PerformanceTrend key={selected.id} history={history} />
              <ScopePanel history={history} />
            </>
          )}
        </Stack>
      </Box>
    </>
  );
}
