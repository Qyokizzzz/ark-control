import { useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { PlayIcon, StopIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  activeMapStart,
  canCancelPendingStart,
  canTerminateStartup,
  commandPermission,
  createOperationId,
  instanceTarget,
} from '@ark-control/common';
import type { Instance, MapStartJob, MapStopBatchResult } from '@ark-control/common';
import { request } from '@/api';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';
import Status from './Status';

const labels: Record<MapStartJob['status'], string> = {
  queued: '排队中',
  preparing: '准备服务端',
  starting: '地图加载中',
  succeeded: '启动完成',
  failed: '启动失败',
  cancelled: '已取消',
};

type Target = { id: string; kind: 'start' | 'restart' | 'stop' | 'force-stop' };
const activeStatuses = ['queued', 'leased', 'executing', 'cancelling'];
const actionLabels = { start: '启动', restart: '重启', stop: '关闭', 'force-stop': '终止启动' };

export default function BulkMapActionsDialog({
  mode,
  instances,
  groupName,
  onClose,
}: {
  mode: 'start' | 'stop';
  instances: readonly Instance[];
  groupName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const data = useWorkspaceStore((state) => state.data);
  const load = useWorkspaceStore((state) => state.load);
  const can = useWorkspaceCan();
  const shutdown = mode === 'stop';
  const maps = instances.filter((map) =>
    shutdown
      ? can('maps.stop', instanceTarget(map))
      : can('maps.start', instanceTarget(map)) || can('maps.restart', instanceTarget(map)),
  );
  const mapIds = new Set(maps.map((map) => map.id));
  const jobs = new Map(
    data?.mapStarts?.filter((job) => mapIds.has(job.id)).map((job) => [job.id, job]),
  );
  const commands = new Map(
    data?.commands
      .filter((command) => mapIds.has(command.instanceId))
      .map((command) => [command.id, command]),
  );
  const activeCommands = [...commands.values()].filter(({ status }) =>
    activeStatuses.includes(status),
  );
  const candidates = maps.flatMap((map) => {
    const job = jobs.get(map.id);
    const pending = !!job && activeMapStart(job);
    const running = !!map.pid || map.status === 'running';
    const active = activeCommands.filter(({ instanceId }) => instanceId === map.id);
    const cancelPending = shutdown && canCancelPendingStart(map, job, active);
    const terminate = shutdown && active.length <= 1 && canTerminateStartup(map, active[0]);
    const kind: Target['kind'] = terminate
      ? 'force-stop'
      : shutdown
        ? 'stop'
        : running
          ? 'restart'
          : 'start';
    if (!can(commandPermission[kind], instanceTarget(map))) return [];
    if (
      shutdown
        ? !(terminate || running || pending || (map.autoRestart && map.desiredState === 'running'))
        : pending
    )
      return [];
    if (!shutdown && ['starting', 'stopping', 'deleting'].includes(map.status)) return [];
    return [{ map, kind, cancelPending, busyMap: active.length > 0 }];
  });
  const [selected, setSelected] = useState(() => candidates.map(({ map }) => map.id));
  const [prepareMissing, setPrepareMissing] = useState(true);
  const [countdown, setCountdown] = useState('30');
  const [stops, setStops] = useState<MapStopBatchResult[]>(() =>
    shutdown
      ? activeCommands
          .filter(
            ({ kind, payload }) =>
              kind === 'stop' || (kind === 'force-stop' && payload.terminateStartup === true),
          )
          .map((command) => ({ id: command.instanceId, status: 'submitted', command }))
      : [],
  );
  const [showProgress, setShowProgress] = useState(() =>
    shutdown ? stops.length > 0 : [...jobs.values()].some(activeMapStart),
  );
  const [submitted, setSubmitted] = useState<MapStartJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef({ fingerprint: '', batchId: '', keys: new Map<string, string>() });
  const rows = candidates.map(({ map, kind, busyMap, cancelPending }) => {
    const host = data?.hosts.find(({ id }) => id === map.hostId);
    const needsFiles = !shutdown && !map.installed;
    const canPrepare =
      kind === 'start' && prepareMissing && can('maps.install', instanceTarget(map));
    const blocked =
      kind === 'force-stop' || cancelPending
        ? null
        : host?.status !== 'online'
          ? '主机离线'
          : busyMap || ['starting', 'stopping', 'deleting'].includes(map.status)
            ? '任务执行中'
            : needsFiles && !canPrepare
              ? '请先准备此地图的服务端文件。'
              : null;
    return { map, kind, host, needsFiles, blocked, cancelPending };
  });
  const eligible = rows.filter(({ blocked }) => !blocked);
  const selection = eligible.filter(({ map }) => selected.includes(map.id));
  const chosen = selection.map(({ map, kind }): Target => ({ id: map.id, kind }));
  const needsCountdown = selection.some(
    ({ kind, cancelPending }) => !cancelPending && (kind === 'stop' || kind === 'restart'),
  );
  const seconds = Number(countdown);
  const validCountdown =
    !!countdown.trim() && Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600;
  const tracked = maps
    .flatMap((map) => {
      const latest = jobs.get(map.id);
      const newJob = submitted.find(({ id }) => id === map.id);
      const job = latest && (!newJob || latest.createdAt >= newJob.createdAt) ? latest : newJob;
      return job ? [{ map, job }] : [];
    })
    .sort(
      (left, right) =>
        right.job.createdAt.localeCompare(left.job.createdAt) || left.job.order - right.job.order,
    );

  const submit = async (targets: Target[], prepare: boolean, countdownSeconds: number) => {
    if (busy || !targets.length) return;
    const fingerprint = JSON.stringify({ targets, prepare, countdownSeconds });
    if (attempt.current.fingerprint !== fingerprint)
      attempt.current = {
        fingerprint,
        batchId: createOperationId(),
        keys: new Map(targets.map(({ id }) => [id, createOperationId()])),
      };
    setBusy(true);
    setError(null);
    try {
      if (shutdown) {
        setStops(
          await request<MapStopBatchResult[]>('/instances/batch/stop', 'POST', {
            countdownSeconds,
            targets: targets.map(({ id }) => ({
              instanceId: id,
              idempotencyKey: attempt.current.keys.get(id),
            })),
          }),
        );
      } else {
        setSubmitted(
          await request<MapStartJob[]>('/instances/batch/start', 'POST', {
            instanceIds: targets.map(({ id }) => id),
            restartIds: targets.filter(({ kind }) => kind === 'restart').map(({ id }) => id),
            prepareMissing: prepare,
            countdownSeconds,
            batchId: attempt.current.batchId,
          }),
        );
      }
      attempt.current.fingerprint = '';
      setShowProgress(true);
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('无法提交批量操作。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose}>
      <DialogTitle>
        {shutdown
          ? t(showProgress ? '批量关闭进度' : '一键关闭')
          : t(showProgress ? '批量启动/重启进度' : '一键启动/重启')}
        · {groupName}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {error && <Alert severity="error">{error}</Alert>}
          {showProgress && shutdown ? (
            <Stack spacing={1} sx={{ maxHeight: 400, overflowY: 'auto', pr: 1 }} aria-live="polite">
              {stops
                .filter((item) => mapIds.has(item.id))
                .map((item) => {
                  const map = maps.find(({ id }) => id === item.id);
                  const command =
                    item.status === 'submitted'
                      ? (commands.get(item.command.id) ?? item.command)
                      : null;
                  const progress =
                    item.status === 'failed' ? item.error : (command?.error ?? command?.progress);
                  return (
                    <Stack
                      key={item.id}
                      gap={0.5}
                      sx={{ borderBottom: 1, borderColor: 'divider', pb: 1 }}
                    >
                      <Stack
                        direction="row"
                        justifyContent="space-between"
                        alignItems="center"
                        gap={1}
                      >
                        <Typography fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>
                          {map?.name ?? item.id}
                        </Typography>
                        {command?.result?.startupCancelled === true ? (
                          <Chip size="small" color="success" label={t('已取消启动')} />
                        ) : command?.status === 'succeeded' || item.status === 'skipped' ? (
                          <Chip size="small" color="success" label={t('已停服')} />
                        ) : command?.payload.terminateStartup === true &&
                          activeStatuses.includes(command.status) ? (
                          <Chip size="small" label={t('正在终止启动')} />
                        ) : (
                          <Status
                            value={
                              item.status === 'failed' ? 'failed' : (command?.status ?? 'queued')
                            }
                          />
                        )}
                      </Stack>
                      {progress && (
                        <Typography
                          variant="body2"
                          color={
                            item.status === 'failed' || command?.error
                              ? 'error.main'
                              : 'text.secondary'
                          }
                          sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
                        >
                          {t(progress)}
                        </Typography>
                      )}
                    </Stack>
                  );
                })}
            </Stack>
          ) : showProgress ? (
            <>
              <Typography variant="body2" color="text.secondary" aria-live="polite">
                {t('已完成 {{ready}} 张 · 处理中 {{pending}} 张 · 失败 {{failed}} 张', {
                  ready: tracked.filter(({ job }) => job.status === 'succeeded').length,
                  pending: tracked.filter(({ job }) => activeMapStart(job)).length,
                  failed: tracked.filter(({ job }) => job.status === 'failed').length,
                })}
              </Typography>
              <Stack spacing={1} sx={{ maxHeight: 400, overflowY: 'auto', pr: 1 }}>
                {tracked.map(({ map, job }) => {
                  const host = data?.hosts.find(({ id }) => id === map.hostId);
                  const command = job.commandId ? commands.get(job.commandId) : undefined;
                  const progress =
                    job.error ??
                    (job.status === 'queued' ? job.waitReason : undefined) ??
                    (activeMapStart(job)
                      ? host?.lastSeenAt && host.status !== 'online'
                        ? '等待主机助手重新连接。'
                        : job.status === 'starting' &&
                            map.status === 'starting' &&
                            map.startup?.message
                          ? map.startup.message
                          : job.status === 'preparing' && command?.status === 'succeeded'
                            ? '等待主机助手确认服务端文件。'
                            : command?.progress
                      : undefined);
                  return (
                    <Stack
                      key={map.id}
                      spacing={0.5}
                      sx={{ borderBottom: 1, borderColor: 'divider', pb: 1 }}
                    >
                      <Stack
                        direction="row"
                        alignItems="center"
                        justifyContent="space-between"
                        gap={1}
                      >
                        <Typography fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>
                          {map.name}
                        </Typography>
                        <Chip
                          size="small"
                          color={
                            job.status === 'failed'
                              ? 'error'
                              : job.status === 'succeeded'
                                ? 'success'
                                : 'default'
                          }
                          label={t(
                            job.kind === 'restart' && job.status === 'succeeded'
                              ? '重启完成'
                              : job.kind === 'restart' && job.status === 'failed'
                                ? '重启失败'
                                : job.kind === 'restart' && job.status === 'starting'
                                  ? '重启中'
                                  : labels[job.status],
                          )}
                        />
                      </Stack>
                      <Typography variant="caption" color="text.secondary">
                        {[host?.name, t(actionLabels[job.kind ?? 'start'])]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography>
                      {progress && (
                        <Typography
                          variant="body2"
                          color={job.status === 'failed' ? 'error.main' : 'text.secondary'}
                          sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
                        >
                          {t(progress)}
                        </Typography>
                      )}
                      {job.status === 'failed' &&
                        eligible.some(
                          ({ map: candidate, kind }) =>
                            candidate.id === map.id && kind === (job.kind ?? 'start'),
                        ) && (
                          <Box>
                            <Button
                              size="small"
                              disabled={busy}
                              onClick={() =>
                                void submit(
                                  [{ id: map.id, kind: job.kind ?? 'start' }],
                                  job.prepareMissing,
                                  job.countdownSeconds ?? 0,
                                )
                              }
                            >
                              {t('重试')}
                            </Button>
                          </Box>
                        )}
                    </Stack>
                  );
                })}
                {!tracked.length && (
                  <Alert severity="info">{t('本次所选地图已在运行或启动队列中。')}</Alert>
                )}
              </Stack>
            </>
          ) : (
            <>
              <Typography variant="body2" color="text.secondary">
                {t(
                  shutdown
                    ? '启动中的地图立即终止启动，排队中的地图取消启动。运行中的地图倒计时结束后保存世界并正常关闭。'
                    : '支持并行的主机助手可同时启动或重启不同地图，旧版助手按顺序执行。',
                )}
              </Typography>
              {!shutdown && (
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={prepareMissing}
                      onChange={(_event, checked) => setPrepareMissing(checked)}
                      disabled={busy}
                    />
                  }
                  label={t('自动准备服务端后启动')}
                />
              )}
              {needsCountdown && (
                <TextField
                  type="number"
                  size="small"
                  label={t('倒计时（秒）')}
                  value={countdown}
                  onChange={(event) => setCountdown(event.target.value)}
                  error={!validCountdown}
                  helperText={!validCountdown ? t('请输入 0 到 3600 之间的整数。') : undefined}
                  disabled={busy}
                  slotProps={{ htmlInput: { min: 0, max: 3600, step: 1 } }}
                />
              )}
              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Typography variant="body2">
                  {t('已选 {{count}} 张地图', { count: chosen.length })}
                </Typography>
                <Stack direction="row">
                  <Button
                    size="small"
                    disabled={busy || !eligible.length || chosen.length === eligible.length}
                    onClick={() => setSelected(eligible.map(({ map }) => map.id))}
                  >
                    {t('全选')}
                  </Button>
                  <Button
                    size="small"
                    disabled={busy || !chosen.length}
                    onClick={() => setSelected([])}
                  >
                    {t('清空')}
                  </Button>
                </Stack>
              </Stack>
              <Stack sx={{ maxHeight: 330, overflowY: 'auto', pr: 1 }}>
                {rows.map(({ map, kind, host, needsFiles, blocked, cancelPending }) => {
                  return (
                    <FormControlLabel
                      key={map.id}
                      sx={{ ml: 0, my: 0.25 }}
                      disabled={busy || !!blocked}
                      control={
                        <Checkbox
                          checked={!blocked && selected.includes(map.id)}
                          onChange={(_event, checked) =>
                            setSelected((current) =>
                              checked
                                ? [...current, map.id]
                                : current.filter((id) => id !== map.id),
                            )
                          }
                        />
                      }
                      label={
                        <Stack spacing={0.25}>
                          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                            {map.name}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {[
                              host?.name,
                              t(cancelPending ? '取消启动' : actionLabels[kind]),
                              kind === 'force-stop' && host?.status !== 'online'
                                ? t('主机助手当前未连接，恢复连接后会执行终止启动任务。')
                                : '',
                              needsFiles && !blocked ? t('待准备服务端') : '',
                              blocked ? t(blocked) : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </Typography>
                        </Stack>
                      }
                    />
                  );
                })}
                {!candidates.length && (
                  <Alert severity="info">
                    {t(shutdown ? '暂无可关闭的地图。' : '暂无可启动或重启的地图。')}
                  </Alert>
                )}
              </Stack>
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        {showProgress ? (
          <>
            <Button onClick={() => setShowProgress(false)} disabled={busy || !candidates.length}>
              {t('选择地图')}
            </Button>
            <Button onClick={onClose} disabled={busy}>
              {t('关闭')}
            </Button>
          </>
        ) : (
          <>
            {(shutdown ? stops.length : tracked.length) > 0 && (
              <Button onClick={() => setShowProgress(true)} disabled={busy}>
                {t('查看操作进度')}
              </Button>
            )}
            <Button onClick={onClose} disabled={busy}>
              {t('取消')}
            </Button>
            <Button
              variant="contained"
              color={shutdown ? 'error' : 'primary'}
              startIcon={shutdown ? <StopIcon size={16} /> : <PlayIcon size={16} />}
              disabled={busy || !chosen.length || (needsCountdown && !validCountdown)}
              onClick={() => void submit(chosen, prepareMissing, needsCountdown ? seconds : 0)}
            >
              {t(shutdown ? '关闭 {{count}} 张地图' : '启动/重启 {{count}} 张地图', {
                count: chosen.length,
              })}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
