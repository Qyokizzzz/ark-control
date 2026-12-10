import { useState } from 'react';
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
  Typography,
} from '@mui/material';
import { PlayIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { activeMapStart, instanceTarget } from '@ark-control/common';
import type { MapStartJob } from '@ark-control/common';
import { request } from '@/api';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';

const labels: Record<MapStartJob['status'], string> = {
  queued: '排队中',
  preparing: '准备服务端',
  starting: '地图加载中',
  succeeded: '启动完成',
  failed: '启动失败',
  cancelled: '已取消',
};

export default function BulkStartDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const data = useWorkspaceStore((state) => state.data);
  const load = useWorkspaceStore((state) => state.load);
  const can = useWorkspaceCan();
  const maps = (data?.instances ?? []).filter((map) => can('maps.start', instanceTarget(map)));
  const jobs = new Map(data?.mapStarts?.map((job) => [job.id, job]));
  const candidates = maps.filter((map) => {
    const job = jobs.get(map.id);
    return !['running', 'starting'].includes(map.status) && !(job && activeMapStart(job));
  });
  const [selected, setSelected] = useState(() => candidates.map(({ id }) => id));
  const [prepareMissing, setPrepareMissing] = useState(true);
  const [showProgress, setShowProgress] = useState(() => [...jobs.values()].some(activeMapStart));
  const [submitted, setSubmitted] = useState<MapStartJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligible = candidates.filter(
    (map) => map.installed || (prepareMissing && can('maps.install', instanceTarget(map))),
  );
  const chosen = eligible.filter(({ id }) => selected.includes(id)).map(({ id }) => id);
  const tracked = maps
    .flatMap((map) => {
      const job = jobs.get(map.id) ?? submitted.find(({ id }) => id === map.id);
      return job ? [{ map, job }] : [];
    })
    .sort(
      (left, right) =>
        right.job.createdAt.localeCompare(left.job.createdAt) || left.job.order - right.job.order,
    );

  const submit = async (instanceIds: string[], prepare: boolean) => {
    if (busy || !instanceIds.length) return;
    setBusy(true);
    setError(null);
    try {
      const queued = await request<MapStartJob[]>('/instances/batch/start', 'POST', {
        instanceIds,
        prepareMissing: prepare,
      });
      setSubmitted(queued);
      setShowProgress(true);
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('批量启动提交失败。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose}>
      <DialogTitle>{t(showProgress ? '批量启动进度' : '一键启动')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {error && <Alert severity="error">{error}</Alert>}
          {showProgress ? (
            <>
              <Typography variant="body2" color="text.secondary" aria-live="polite">
                {t('已启动 {{ready}} 张 · 处理中 {{pending}} 张 · 失败 {{failed}} 张', {
                  ready: tracked.filter(({ job }) => job.status === 'succeeded').length,
                  pending: tracked.filter(({ job }) => activeMapStart(job)).length,
                  failed: tracked.filter(({ job }) => job.status === 'failed').length,
                })}
              </Typography>
              <Stack spacing={1} sx={{ maxHeight: 400, overflowY: 'auto', pr: 1 }}>
                {tracked.map(({ map, job }) => {
                  const host = data?.hosts.find(({ id }) => id === map.hostId);
                  const command = data?.commands.find(({ id }) => id === job.commandId);
                  const progress =
                    job.error ??
                    (activeMapStart(job)
                      ? host?.lastSeenAt && host.status !== 'online'
                        ? '等待主机助手重新连接。'
                        : job.status === 'starting' && map.startup?.message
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
                          label={t(labels[job.status])}
                        />
                      </Stack>
                      <Typography variant="caption" color="text.secondary">
                        {host?.name}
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
                      {job.status === 'failed' && !['running', 'starting'].includes(map.status) && (
                        <Box>
                          <Button
                            size="small"
                            disabled={busy}
                            onClick={() => void submit([map.id], job.prepareMissing)}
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
                {t('同一台主机逐张启动，多台主机并行。')}
              </Typography>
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
              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Typography variant="body2">
                  {t('已选 {{count}} 张地图', { count: chosen.length })}
                </Typography>
                <Stack direction="row">
                  <Button
                    size="small"
                    disabled={busy || !eligible.length || chosen.length === eligible.length}
                    onClick={() => setSelected(eligible.map(({ id }) => id))}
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
                {candidates.map((map) => {
                  const host = data?.hosts.find(({ id }) => id === map.hostId);
                  const available =
                    map.installed || (prepareMissing && can('maps.install', instanceTarget(map)));
                  return (
                    <FormControlLabel
                      key={map.id}
                      sx={{ ml: 0, my: 0.25 }}
                      disabled={busy || !available}
                      control={
                        <Checkbox
                          checked={available && selected.includes(map.id)}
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
                              !map.installed ? t('待准备服务端') : '',
                              host?.status !== 'online' ? t('主机离线') : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </Typography>
                        </Stack>
                      }
                    />
                  );
                })}
                {!candidates.length && <Alert severity="info">{t('暂无待启动地图。')}</Alert>}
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
            {tracked.length > 0 && (
              <Button onClick={() => setShowProgress(true)} disabled={busy}>
                {t('查看启动进度')}
              </Button>
            )}
            <Button onClick={onClose} disabled={busy}>
              {t('取消')}
            </Button>
            <Button
              variant="contained"
              startIcon={<PlayIcon size={16} />}
              disabled={busy || !chosen.length}
              onClick={() => void submit(chosen, prepareMissing)}
            >
              {t('启动 {{count}} 张地图', { count: chosen.length })}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
