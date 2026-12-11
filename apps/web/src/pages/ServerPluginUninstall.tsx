import { useEffect, useId, useRef, useState } from 'react';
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
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import {
  PLUGIN_MAP_LIMIT,
  PLUGIN_REPORT_LIMIT,
  createOperationId,
  planPluginUninstall,
  pluginDependents,
} from '@ark-control/common';
import type {
  GameBranch,
  PluginBatchUninstallRequest,
  PluginBatchUninstallResult,
  PluginKey,
  PluginMap,
  PluginUninstallItemStatus,
  PluginUninstallTarget,
} from '@ark-control/common';
import { request } from '@/api';
import { FormDialog } from '@/components';

const resultLabels: Record<PluginUninstallItemStatus, string> = {
  queued: '待执行',
  running: '卸载中',
  removed: '已卸载',
  skipped: '已跳过',
  blocked: '待处理',
  failed: '失败',
};

function affectedPlugins(map: PluginMap, selected: PluginKey[], installed: PluginKey[]) {
  const affected = new Set(
    selected.flatMap((id) => pluginDependents(id, installed, map.report?.dependencies)),
  );
  return installed.filter((id) => !selected.includes(id) && affected.has(id));
}

function PluginPicker({
  options,
  selected,
  onChange,
  name,
  disabled,
}: {
  options: PluginKey[];
  selected: PluginKey[];
  onChange: (ids: PluginKey[]) => void;
  name: (id: PluginKey) => string;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  return (
    <FormControl fullWidth disabled={disabled}>
      <InputLabel id={labelId}>{t('插件')}</InputLabel>
      <Select
        multiple
        labelId={labelId}
        label={t('插件')}
        value={selected}
        onChange={(event) => {
          const value = event.target.value;
          onChange(
            typeof value === 'string'
              ? options.filter((id) => value.split(',').includes(id))
              : value,
          );
        }}
        renderValue={(values) => values.map(name).join('、')}
        MenuProps={{ slotProps: { paper: { sx: { maxHeight: 320 } } } }}
      >
        {options.map((id) => (
          <MenuItem key={id} value={id}>
            <Checkbox size="small" checked={selected.includes(id)} tabIndex={-1} aria-hidden />
            {name(id)}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}

export function PluginUninstallDialog({
  map,
  name,
  onClose,
  onSubmitted,
}: {
  map: PluginMap;
  name: (id: PluginKey) => string;
  onClose: () => void;
  onSubmitted: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<PluginKey[]>([]);
  const attempt = useRef({ key: '', fingerprint: '' });
  const installed = [...new Set(map.report?.installed)];
  const selected = installed.filter((id) => selection.includes(id));
  const dependencies = map.report?.dependencies;
  const remaining = installed.filter((id) => !selected.includes(id));
  const warned = affectedPlugins(map, selected, installed);
  const unknown =
    selected.length > 0 && remaining.some((id) => id !== 'arkapi' && !dependencies?.[id]);

  return (
    <FormDialog
      title="卸载地图插件"
      description={t('只卸载「{{map}}」上的插件，原文件和配置会备份在游戏主机。', {
        map: map.name,
      })}
      initial={{}}
      fields={[{ key: 'plugins', label: '插件' }]}
      renderField={(_field, _values, _change, sending) => (
        <Stack spacing={1.5}>
          <PluginPicker
            options={installed}
            selected={selected}
            onChange={setSelection}
            name={name}
            disabled={sending}
          />
          {warned.length > 0 && (
            <Alert severity="warning">
              {t('卸载后，以下插件可能无法加载或使用：{{plugins}}', {
                plugins: warned.map(name).join('、'),
              })}
            </Alert>
          )}
          {unknown && (
            <Alert severity="warning">
              {t('部分插件的依赖清单不可用，请在卸载后核对加载状态。')}
            </Alert>
          )}
        </Stack>
      )}
      submitLabel="卸载插件"
      submitDisabled={!!map.blocked || !map.pluginManagementSupported || !selected.length}
      onClose={onClose}
      onSubmit={async () => {
        const pluginIds = [...selected].sort();
        const fingerprint = JSON.stringify(pluginIds);
        if (attempt.current.fingerprint !== fingerprint)
          attempt.current = { fingerprint, key: createOperationId() };
        await request('/server-plugins/uninstall', 'POST', {
          scopeId: map.scopeId,
          mapId: map.id,
          pluginIds,
          idempotencyKey: attempt.current.key,
        });
        await onSubmitted();
      }}
    />
  );
}

function BatchResults({
  result,
  name,
}: {
  result: PluginBatchUninstallResult;
  name: (id: PluginKey, mapId: string) => string;
}) {
  const { t } = useTranslation();
  return (
    <Stack spacing={2} divider={<Divider flexItem />}>
      {result.maps.map((map) => {
        const groups = new Map<
          string,
          {
            status: PluginUninstallItemStatus;
            message?: string;
            ids: PluginKey[];
          }
        >();
        for (const item of map.plugins) {
          const key = JSON.stringify([item.status, item.message]);
          const group = groups.get(key) ?? { status: item.status, message: item.message, ids: [] };
          group.ids.push(item.pluginId);
          groups.set(key, group);
        }
        return (
          <Stack key={map.id} gap={0.75}>
            <Typography variant="subtitle2">{map.name}</Typography>
            {map.stop && (
              <Typography variant="body2" color={map.stop.error ? 'error.main' : 'text.secondary'}>
                {t(
                  map.stop.status === 'succeeded'
                    ? '已停服'
                    : map.stop.status === 'cancelled'
                      ? '停服已取消'
                      : (map.stop.error ?? map.stop.progress),
                )}
              </Typography>
            )}
            {[...groups].map(([key, group]) => (
              <Stack key={key} direction="row" spacing={1} alignItems="flex-start">
                <Chip
                  size="small"
                  label={t(resultLabels[group.status])}
                  color={
                    group.status === 'failed'
                      ? 'error'
                      : group.status === 'blocked'
                        ? 'warning'
                        : group.status === 'removed'
                          ? 'success'
                          : 'default'
                  }
                />
                <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography variant="body2">
                    {group.ids.map((id) => name(id, map.id)).join('、')}
                  </Typography>
                  {group.message && (
                    <Typography variant="caption" color="text.secondary">
                      {t(group.message)}
                    </Typography>
                  )}
                </Box>
              </Stack>
            ))}
          </Stack>
        );
      })}
    </Stack>
  );
}

export function PluginBatchUninstallDialog({
  maps,
  scope,
  initialId,
  name,
  onClose,
  onSubmitted,
}: {
  maps: PluginMap[];
  scope?: { id: string; name: string };
  initialId?: string;
  name: (id: PluginKey, branch: GameBranch) => string;
  onClose: () => void;
  onSubmitted: (id: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [allMaps, setAllMaps] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [plugins, setPlugins] = useState<PluginKey[]>([]);
  const [stopFirst, setStopFirst] = useState(false);
  const [retry, setRetry] = useState<{ scopeId?: string; targets: PluginUninstallTarget[] }>();
  const [batchId, setBatchId] = useState(initialId);
  const [result, setResult] = useState<PluginBatchUninstallResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef({ key: '', fingerprint: '' });
  const active = result?.maps.some((map) =>
    map.plugins.some(({ status }) => status === 'queued' || status === 'running'),
  );
  const finished = !!result && !active;
  useEffect(() => {
    if (!batchId || finished) return;
    let cancelled = false;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = await request<PluginBatchUninstallResult>(
          '/server-plugins/uninstall/batch/' + batchId,
        );
        if (!cancelled) {
          setResult(next);
          setError('');
        }
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure.message : '无法读取卸载结果。');
      } finally {
        pending = false;
      }
    };
    void refresh();
    const interval = setInterval(() => void refresh(), 3500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [batchId, finished]);

  const scopeId = retry ? retry.scopeId : allMaps ? undefined : scope?.id;
  const retryItems = new Map(retry?.targets.map(({ mapId, pluginIds }) => [mapId, pluginIds]));
  const eligible = maps.flatMap((map) =>
    map.uninstall && (!scopeId || map.scopeId === scopeId) && (!retry || retryItems.has(map.id))
      ? [{ map, availability: map.uninstall }]
      : [],
  );
  const labels = new Map<PluginKey, string>();
  for (const { map, availability } of eligible)
    for (const id of availability.installed ?? []) labels.set(id, name(id, map.branch));
  const options = [...labels.keys()].sort((a, b) => labels.get(a)!.localeCompare(labels.get(b)!));
  const selectedPlugins = options.filter((id) => plugins.includes(id));
  const preview = eligible.map(({ map, availability }) => {
    const pluginIds = retryItems.get(map.id) ?? selectedPlugins;
    const plan = planPluginUninstall(availability, pluginIds, stopFirst);
    const dependents = plan.blocked
      ? []
      : affectedPlugins(map, plan.remaining, availability.installed ?? []);
    return { map, pluginIds, plan, dependents, checked: !excluded.includes(map.id) };
  });
  const selected = preview.filter(({ checked }) => checked);
  const targets = selected.flatMap(({ map, pluginIds }) =>
    pluginIds.length ? [{ mapId: map.id, pluginIds }] : [],
  );
  const toStop = selected.filter(({ plan }) => plan.stop).length;
  const disabled =
    !targets.length ||
    targets.length > PLUGIN_MAP_LIMIT ||
    selectedPlugins.length > PLUGIN_REPORT_LIMIT;
  const retryTargets =
    result?.maps.flatMap((map) => {
      const pluginIds = map.plugins
        .filter(({ status }) => status === 'blocked' || status === 'failed')
        .map(({ pluginId }) => pluginId);
      return pluginIds.length ? [{ mapId: map.id, pluginIds }] : [];
    }) ?? [];

  const submit = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    const fingerprint = JSON.stringify({ scopeId, targets, stopFirst });
    if (attempt.current.fingerprint !== fingerprint)
      attempt.current = { fingerprint, key: createOperationId() };
    try {
      const input: PluginBatchUninstallRequest = {
        scopeId,
        targets,
        stopFirst,
        idempotencyKey: attempt.current.key,
      };
      const next = await request<PluginBatchUninstallResult>(
        '/server-plugins/uninstall/batch',
        'POST',
        input,
      );
      setResult(next);
      setBatchId(next.id);
      await onSubmitted(next.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '无法提交批量卸载。');
    } finally {
      setBusy(false);
    }
  };
  const startRetry = () => {
    setRetry({ scopeId: result?.scopeId, targets: retryTargets });
    setExcluded([]);
    setStopFirst(false);
    setError('');
    setBatchId(undefined);
    setResult(undefined);
    attempt.current = { key: '', fingerprint: '' };
  };

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={busy ? undefined : onClose}
      aria-labelledby="plugin-batch-title"
    >
      <DialogTitle id="plugin-batch-title">
        {t(batchId ? '批量卸载结果' : retry ? '重试待处理项' : '批量卸载插件')}
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {error && <Alert severity="error">{t(error)}</Alert>}
          {batchId ? (
            <>
              {((!result && !error) || active) && <LinearProgress />}
              {result && (
                <BatchResults
                  result={result}
                  name={(id, mapId) =>
                    name(id, maps.find((map) => map.id === mapId)?.branch ?? 'public')
                  }
                />
              )}
            </>
          ) : (
            <>
              {!retry && scope && maps.some((map) => map.uninstall && map.scopeId !== scope.id) && (
                <TextField
                  select
                  label={t('卸载范围')}
                  value={allMaps ? 'all' : 'current'}
                  disabled={busy}
                  onChange={(event) => {
                    setAllMaps(event.target.value === 'all');
                    setExcluded([]);
                  }}
                >
                  <MenuItem value="current">
                    {t('当前分组 · {{name}}', { name: scope.name })}
                  </MenuItem>
                  <MenuItem value="all">{t('全部授权地图')}</MenuItem>
                </TextField>
              )}
              {!retry && (
                <Stack spacing={0.5}>
                  <PluginPicker
                    options={options}
                    selected={selectedPlugins}
                    name={(id) => labels.get(id) ?? id}
                    onChange={setPlugins}
                    disabled={busy || !options.length}
                  />
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        checked={!!options.length && selectedPlugins.length === options.length}
                        indeterminate={
                          !!selectedPlugins.length && selectedPlugins.length < options.length
                        }
                        disabled={busy || !options.length}
                        onChange={(_, checked) => setPlugins(checked ? options : [])}
                      />
                    }
                    label={t('全选插件')}
                  />
                </Stack>
              )}
              <FormControlLabel
                control={
                  <Checkbox
                    checked={stopFirst}
                    disabled={busy}
                    onChange={(_, checked) => setStopFirst(checked)}
                  />
                }
                label={t('先停服再卸载')}
              />
              {!!toStop && (
                <Alert severity="warning">
                  {t('将为 {{count}} 张地图执行 30 秒倒计时，保存世界后停服。', { count: toStop })}
                </Alert>
              )}
              <Box>
                <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between">
                  <Typography variant="subtitle2">{t('目标地图')}</Typography>
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        checked={!!preview.length && selected.length === preview.length}
                        indeterminate={!!selected.length && selected.length < preview.length}
                        disabled={busy || !preview.length}
                        onChange={(_, checked) =>
                          setExcluded(checked ? [] : preview.map(({ map }) => map.id))
                        }
                      />
                    }
                    label={t('全选地图')}
                  />
                </Stack>
                <Stack
                  spacing={1.25}
                  divider={<Divider flexItem />}
                  sx={{ maxHeight: 320, overflowY: 'auto' }}
                >
                  {preview.map(({ map, plan, pluginIds, dependents, checked }) => (
                    <Box key={map.id}>
                      <FormControlLabel
                        control={
                          <Checkbox
                            size="small"
                            checked={checked}
                            disabled={busy}
                            onChange={(_, check) =>
                              setExcluded((current) =>
                                check
                                  ? current.filter((id) => id !== map.id)
                                  : [...current, map.id],
                              )
                            }
                          />
                        }
                        label={
                          <Box sx={{ overflowWrap: 'anywhere' }}>
                            <Typography variant="body2">{map.name}</Typography>
                            <Typography variant="caption" color="text.secondary">
                              {map.hostName}
                            </Typography>
                          </Box>
                        }
                      />
                      {checked && !!pluginIds.length && (
                        <Stack sx={{ pl: 4, pb: 0.5 }} gap={0.5}>
                          {retry && (
                            <Typography variant="body2">
                              {pluginIds.map((id) => name(id, map.branch)).join('、')}
                            </Typography>
                          )}
                          <Stack direction="row" flexWrap="wrap" gap={0.5}>
                            {!!plan.remaining.length && (
                              <Chip
                                size="small"
                                color={plan.blocked ? 'warning' : 'default'}
                                label={
                                  plan.blocked
                                    ? t(plan.blocked)
                                    : plan.stop
                                      ? t('停服后卸载 {{count}} 项', {
                                          count: plan.remaining.length,
                                        })
                                      : t('将卸载 {{count}} 项', { count: plan.remaining.length })
                                }
                              />
                            )}
                            {pluginIds.length > plan.remaining.length && (
                              <Chip
                                size="small"
                                label={t('跳过 {{count}} 项', {
                                  count: pluginIds.length - plan.remaining.length,
                                })}
                              />
                            )}
                          </Stack>
                          {!!dependents.length && (
                            <Typography variant="caption" color="warning.main">
                              {t('卸载后，以下插件可能无法加载或使用：{{plugins}}', {
                                plugins: dependents.map((id) => name(id, map.branch)).join('、'),
                              })}
                            </Typography>
                          )}
                        </Stack>
                      )}
                    </Box>
                  ))}
                  {!preview.length && (
                    <Typography variant="body2" color="text.secondary">
                      {t('暂无可管理的目标地图。')}
                    </Typography>
                  )}
                </Stack>
              </Box>
              {targets.length > PLUGIN_MAP_LIMIT && (
                <Alert severity="warning">
                  {t('单次最多处理 {{count}} 张地图，请减少勾选。', { count: PLUGIN_MAP_LIMIT })}
                </Alert>
              )}
              {selectedPlugins.length > PLUGIN_REPORT_LIMIT && (
                <Alert severity="warning">
                  {t('单次最多选择 {{count}} 个插件，请减少勾选。', { count: PLUGIN_REPORT_LIMIT })}
                </Alert>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button disabled={busy} onClick={onClose}>
          {t(batchId ? '关闭' : '取消')}
        </Button>
        {batchId ? (
          finished &&
          retryTargets.length > 0 && (
            <Button onClick={startRetry} disabled={busy}>
              {t('重试待处理项')}
            </Button>
          )
        ) : (
          <Button
            color="error"
            variant="contained"
            disabled={busy || disabled}
            onClick={() => void submit()}
          >
            {t(busy ? '正在处理…' : '确认卸载')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
