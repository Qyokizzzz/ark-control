import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  LinearProgress,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import {
  MAPS,
  createOperationId,
  GAME_BRANCHES,
  STEAM_SERVER_NAME_LIMIT,
  applyClusterPreset,
  defaultSteamServerName,
  effectiveGameConfig,
  estimateCapacity,
  gameConfigSchema,
  shareableServerFiles,
  workshopMods,
} from '@ark-control/common';
import type { ClusterPresetContent, InstanceBatchRow } from '@ark-control/common';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';
import { request } from '@/api';
import { FormDialog, useMutation } from '@/components';
import type { Field, FormValues } from '@/components';
import ClusterField from './ClusterField';
import FormField from './FormField';
import { useClusterPresets } from './use-cluster-presets';
import {
  defaultChoice,
  systemChoice,
  workspacePresets,
  presetLabel,
  presetForCreation,
} from './workspace-presets';

const defaults = gameConfigSchema.parse({});

type MapOption = (typeof MAPS)[number];
type PreviewResult = { key: string; rows: InstanceBatchRow[]; error?: string };

function MapBatchPreview({
  previewKey,
  result,
  onResult,
  busy,
}: {
  previewKey: string;
  result: PreviewResult | null;
  onResult: (result: PreviewResult | null) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const [revision, setRevision] = useState(0);
  const current = result?.key === previewKey ? result : null;

  useEffect(() => {
    if (!previewKey) return;
    let currentRequest = true;
    void request<InstanceBatchRow[]>('/instances/batch/preview', 'POST', JSON.parse(previewKey))
      .then((rows) => {
        if (currentRequest) onResult({ key: previewKey, rows });
      })
      .catch((failure: unknown) => {
        if (currentRequest)
          onResult({
            key: previewKey,
            rows: [],
            error: failure instanceof Error ? failure.message : '无法预览地图。',
          });
      });
    return () => {
      currentRequest = false;
    };
  }, [previewKey, revision, onResult]);

  if (!previewKey) return null;
  return (
    <Stack spacing={1}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
        <Typography variant="subtitle2">{t('创建预览')}</Typography>
        <Button
          size="small"
          disabled={busy || !current}
          onClick={() => {
            onResult(null);
            setRevision((value) => value + 1);
          }}
        >
          {t('刷新预览')}
        </Button>
      </Stack>
      {!current && (
        <Typography variant="body2" color="text.secondary">
          {t('正在分配可用端口…')}
        </Typography>
      )}
      {current?.error && <Alert severity="error">{current.error}</Alert>}
      {!!current?.rows.length && (
        <Stack sx={{ maxHeight: 228, overflowY: 'auto', pr: 1 }} spacing={1}>
          {current.rows.map(({ map, name, sessionName, gamePort, queryPort, rconPort }) => (
            <Box key={map} sx={{ borderBottom: 1, borderColor: 'divider', pb: 1 }}>
              <Typography variant="body2" fontWeight={600}>
                {name}
              </Typography>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                {sessionName}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t('游戏端口')} {gamePort} · {t('查询端口')} {queryPort} · RCON {rconPort}
              </Typography>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

export default function NewInstanceDialog({
  onClose,
  initialHostId,
  initialFileSource,
  initialClusterId,
  onCreated,
}: {
  onClose: () => void;
  initialHostId?: string;
  initialFileSource?: string;
  initialClusterId?: string;
  onCreated?: (clusterId: string) => void;
}) {
  const data = useWorkspaceStore((state) => state.data);
  const catalog = useClusterPresets();
  const can = useWorkspaceCan();
  const hosts =
    data?.hosts.filter((item) => can('maps.create', { kind: 'host', hostId: item.id })) ?? [];
  const mutate = useMutation();
  const { t } = useTranslation();
  const [selectedMaps, setSelectedMaps] = useState<MapOption[]>([MAPS[0]]);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);
  const lastBatch = useRef<{ fingerprint: string; id: string } | null>(null);
  const batch = selectedMaps.length > 1;
  const previewKeyFor = (values: FormValues) =>
    batch && values.hostId
      ? JSON.stringify({
          hostId: values.hostId,
          clusterId: values.clusterId,
          maps: selectedMaps.map(({ value }) => value),
        })
      : '';
  const count = data?.instances.length ?? 0;
  const groupFor = (values: FormValues) =>
    catalog.groups.find((group) => group.id === values.clusterId);
  const mapNameFor = (values: FormValues) =>
    values.customMapName === true ? String(values.name) : (selectedMaps[0]?.label ?? '');
  const steamNameFor = (values: FormValues) =>
    values.customSteamName === true
      ? String(values.sessionName)
      : defaultSteamServerName(mapNameFor(values), groupFor(values)?.serverNamePrefix);
  const templatesFor = (values: FormValues, kind: ClusterPresetContent['kind']) =>
    workspacePresets(catalog.groups, String(values.clusterId ?? ''), kind);
  const gamePresetFor = (values: FormValues) =>
    presetForCreation(templatesFor(values, 'game'), values.gamePreset);
  const configFor = (values: FormValues) => {
    const base = {
      ...defaults,
      sessionName: steamNameFor(values),
      maxPlayers: Number(values.maxPlayers || 20),
      pve: values.pve === true,
    };
    const game = gamePresetFor(values);
    const mods = presetForCreation(templatesFor(values, 'mods'), values.modsPreset);
    const withGame = game ? applyClusterPreset(base, game) : base;
    return mods ? applyClusterPreset(withGame, mods) : withGame;
  };
  const presetField = (values: FormValues, kind: ClusterPresetContent['kind']): Field => {
    const { presets, localDefault } = templatesFor(values, kind);
    return {
      key: kind === 'game' ? 'gamePreset' : 'modsPreset',
      label: kind === 'game' ? '游戏配置' : '模组配置',
      kind: 'select',
      options: [
        {
          value: defaultChoice,
          label: localDefault ? presetLabel(localDefault) + '（默认）' : '使用系统默认',
        },
        ...presets
          .filter((p) => p !== localDefault)
          .map((p) => ({ value: p.id, label: presetLabel(p) })),
        ...(localDefault ? [{ value: systemChoice, label: '使用系统默认' }] : []),
      ],
    };
  };
  const fields = (values: FormValues): Field[] => {
    const host = data?.hosts.find((item) => item.id === values.hostId);
    const configuration = configFor(values);
    const sources = (data?.serverFiles ?? []).filter(
      (file) =>
        file.hostId === values.hostId &&
        shareableServerFiles(file) &&
        file.branch === values.branch &&
        !(data?.fileTasks ?? []).some(
          (task) =>
            ['queued', 'leased', 'executing', 'cancelling'].includes(task.status) &&
            (task.assetId === file.id || task.payload.sourceId === file.id),
        ),
    );
    const estimate = host
      ? estimateCapacity(
          host,
          data?.instances ?? [],
          effectiveGameConfig(configuration).maxPlayers,
          workshopMods(configuration).length,
        )
      : null;
    const budget = estimate
      ? t('每张地图预算 {{map}} GB，{{count}} 张合计约 {{total}} GB。', {
          map: (estimate.estimatedMemoryMb / 1024).toFixed(1),
          count: selectedMaps.length,
          total: ((estimate.estimatedMemoryMb * selectedMaps.length) / 1024).toFixed(1),
        })
      : '';
    const helper = !estimate
      ? '先选择主机。'
      : batch
        ? budget +
          (estimate.verdict === 'unknown'
            ? '等待主机资源采样。'
            : `当前可用于启动的内存约 ${(estimate.availableMemoryMb / 1024).toFixed(1)} GB。`) +
          estimate.blockingReasons.join(' ')
        : `启动资源${{ sufficient: '预计充足', tight: '接近上限', insufficient: '不足', unknown: '等待主机采样' }[estimate.verdict]}。地图内存预算约 ${(estimate.estimatedMemoryMb / 1024).toFixed(1)} GB。${estimate.blockingReasons.join(' ')}`;
    const form: Field[] = [
      {
        key: 'maps',
        label: '地图',
      },
      {
        key: 'branch',
        label: 'Steam 版本分支',
        kind: 'select',
        required: true,
        options: [...GAME_BRANCHES],
        disabled: !!groupFor(values),
        helper: '跟随所选分支更新。玩家需在 Steam 选择相同分支；不同分支不会混用下载文件。',
      },
      { key: 'clusterId', label: '互通组' },
      { key: 'name', label: '后台地图名称', required: true, maxLength: 80 },
      {
        key: 'sessionName',
        label: 'Steam 服务器名称',
        required: true,
        maxLength: STEAM_SERVER_NAME_LIMIT,
        helper:
          steamNameFor(values).trim().length > STEAM_SERVER_NAME_LIMIT
            ? '默认 Steam 服名超过 80 个字符，请填写较短的服名。'
            : '默认使用组公共前缀和后台地图名称，可单独修改。',
      },
      ...(values.clusterId || catalog.groups.some((group) => group.presets.length)
        ? [presetField(values, 'game'), presetField(values, 'mods')]
        : []),
      {
        key: 'hostId',
        label: '主机',
        kind: 'select',
        required: true,
        options: hosts.map((item) => ({
          value: item.id,
          label: `${item.name} · ${item.status === 'online' ? '在线' : '待连接'}`,
        })),
        helper,
      },
      {
        key: 'serverFileSource',
        label: '服务端文件来源',
        kind: 'select',
        required: true,
        options: [
          { value: 'auto', label: '自动共用本机同分支文件，没有时下载' },
          ...sources.map((file) => ({
            value: file.id,
            label: `${file.name} · ${file.buildId ?? '未标注版本'}`,
          })),
          ...(!['auto', 'download'].includes(String(values.serverFileSource)) &&
          !sources.some((file) => file.id === values.serverFileSource)
            ? [{ value: String(values.serverFileSource), label: '所选文件当前不可用，请重新选择' }]
            : []),
        ],
        helper: '同一套服务端文件可同时运行多张地图。每张地图使用独立的配置、存档、日志和端口。',
      },
      { key: 'maxPlayers', label: '玩家上限', kind: 'number', min: 1, max: 200, required: true },
      { key: 'gamePort', label: '游戏端口', kind: 'number', min: 1024, max: 65534, required: true },
      {
        key: 'queryPort',
        label: '查询端口',
        kind: 'number',
        min: 1024,
        max: 65534,
        required: true,
      },
      {
        key: 'rconPort',
        label: 'RCON 端口',
        kind: 'number',
        min: 1024,
        max: 65534,
        required: true,
      },
      { key: 'pve', label: 'PVE 模式', kind: 'switch' },
      { key: 'autoRestart', label: '自动拉起', kind: 'switch' },
      { key: 'autoBranchUpdate', label: '自动跟随分支更新（备份后维护重启）', kind: 'switch' },
    ];
    return batch
      ? [
          ...form.filter(
            ({ key }) =>
              !['name', 'sessionName', 'gamePort', 'queryPort', 'rconPort'].includes(key),
          ),
          { key: 'batchPreview', label: '创建预览' },
        ]
      : form;
  };
  const initialGroup = catalog.groups.find(
    (group) => group.id === initialClusterId && group.canJoin,
  );
  const handleSubmit = (values: FormValues) => {
    const draft = configFor(values);
    if (batch) {
      if (previewResult?.key !== previewKeyFor(values) || !previewResult.rows.length)
        throw new Error(t('请等待地图和端口预览完成。'));
      const payload = {
        hostId: values.hostId,
        clusterId: values.clusterId,
        autoRestart: values.autoRestart,
        branch: values.branch,
        autoBranchUpdate: values.autoBranchUpdate,
        serverFileSource: values.serverFileSource,
        config: {
          ...gameConfigSchema.parse({ ...draft, sessionName: defaults.sessionName }),
          sessionName: undefined,
        },
        maps: previewResult.rows,
      };
      const fingerprint = JSON.stringify(payload);
      if (lastBatch.current?.fingerprint !== fingerprint)
        lastBatch.current = { fingerprint, id: createOperationId() };
      const idempotencyKey = lastBatch.current.id;
      return mutate(
        () => request<string[]>('/instances/batch', 'POST', { ...payload, idempotencyKey }),
        (ids) => t('已创建 {{count}} 张地图，可在地图管理中一键启动。', { count: ids.length }),
      );
    }
    if (!selectedMaps.length) throw new Error(t('请至少选择一张地图。'));
    if (draft.sessionName.trim().length > STEAM_SERVER_NAME_LIMIT)
      throw new Error('默认 Steam 服名超过 80 个字符，请填写较短的服名。');
    const config = gameConfigSchema.parse(draft);
    return mutate(() =>
      request('/instances', 'POST', {
        name: values.customMapName === true ? mapNameFor(values) : undefined,
        hostId: values.hostId,
        map: selectedMaps[0]!.value,
        gamePort: Number(values.gamePort),
        queryPort: Number(values.queryPort),
        rconPort: Number(values.rconPort),
        clusterId: values.clusterId,
        autoRestart: values.autoRestart,
        branch: values.branch,
        autoBranchUpdate: values.autoBranchUpdate,
        serverFileSource: values.serverFileSource,
        config: {
          ...config,
          sessionName: values.customSteamName === true ? config.sessionName : undefined,
        },
      }),
    );
  };
  if (initialClusterId && catalog.loading)
    return (
      <Dialog open onClose={onClose} fullWidth maxWidth="sm">
        <DialogContent>
          <Stack gap={2}>
            {t('正在读取工作区配置…')}
            <LinearProgress />
          </Stack>
        </DialogContent>
      </Dialog>
    );
  return (
    <FormDialog
      title="新建地图"
      description="创建后点击准备服务端。已有同分支文件时直接关联，无需复制。启动前会检查主机资源和端口。"
      fields={fields}
      initial={{
        name: '',
        sessionName: '',
        customMapName: false,
        customSteamName: false,
        branch:
          initialGroup?.branch ??
          (data?.serverFiles?.find((file) => file.id === initialFileSource)?.branch ===
          'preaquatica'
            ? 'preaquatica'
            : 'public'),
        autoBranchUpdate: true,
        hostId: hosts.find((item) => item.id === initialHostId)?.id ?? hosts[0]?.id ?? '',
        serverFileSource: initialFileSource ?? 'auto',
        maxPlayers: '20',
        gamePort: String(7777 + count * 2),
        queryPort: String(27015 + count),
        rconPort: String(27020 + count),
        clusterId: initialGroup?.id ?? '',
        gamePreset: defaultChoice,
        modsPreset: defaultChoice,
        pve: true,
        autoRestart: true,
      }}
      onClose={onClose}
      onSubmit={async (values) => {
        await handleSubmit(values);
        onCreated?.(String(values.clusterId));
      }}
      renderField={(field, values, change, busy) => {
        if (field.key === 'maps') {
          return (
            <Stack spacing={0.5}>
              <Autocomplete<MapOption, true>
                multiple
                disableCloseOnSelect
                disabled={busy}
                options={MAPS}
                value={selectedMaps}
                onChange={(_event, maps) => setSelectedMaps(maps)}
                getOptionLabel={(option) => t(option.label)}
                limitTags={3}
                renderOption={(props, option, { selected }) => {
                  const { key, ...row } = props;
                  return (
                    <li key={key} {...row}>
                      <Checkbox
                        checked={selected}
                        size="small"
                        tabIndex={-1}
                        disableRipple
                        sx={{ mr: 1 }}
                      />
                      {t(option.label)}
                    </li>
                  );
                }}
                renderInput={(params) => <TextField {...params} label={t('地图')} />}
              />
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                flexWrap="wrap"
              >
                <Typography variant="caption" color="text.secondary">
                  {t('已选 {{count}} 张地图', { count: selectedMaps.length })}
                </Typography>
                <Stack direction="row">
                  <Button
                    size="small"
                    disabled={busy || selectedMaps.length === MAPS.length}
                    onClick={() => setSelectedMaps([...MAPS])}
                  >
                    {t('全选')}
                  </Button>
                  <Button
                    size="small"
                    disabled={busy || !selectedMaps.length}
                    onClick={() => setSelectedMaps([])}
                  >
                    {t('清空')}
                  </Button>
                </Stack>
              </Stack>
            </Stack>
          );
        }
        if (field.key === 'batchPreview') {
          return (
            <MapBatchPreview
              previewKey={previewKeyFor(values)}
              result={previewResult}
              onResult={setPreviewResult}
              busy={busy}
            />
          );
        }
        if (field.key === 'name' || field.key === 'sessionName') {
          const isMapName = field.key === 'name';
          const customNameKey = isMapName ? 'customMapName' : 'customSteamName';
          return (
            <FormField
              field={field}
              value={isMapName ? mapNameFor(values) : steamNameFor(values)}
              disabled={busy}
              onChange={(value) =>
                change({
                  [field.key]: value,
                  [customNameKey]: true,
                })
              }
              reset={{
                disabled: values[customNameKey] !== true,
                onClick: () => change({ [field.key]: '', [customNameKey]: false }),
              }}
            />
          );
        }
        if (field.key === 'clusterId')
          return (
            <ClusterField
              {...catalog}
              value={String(values.clusterId)}
              disabled={busy}
              onChange={(clusterId) => {
                const selected = catalog.groups.find((group) => group.id === clusterId);
                change({
                  clusterId,
                  gamePreset: defaultChoice,
                  modsPreset: defaultChoice,
                  ...(selected && selected.branch !== values.branch
                    ? { branch: selected.branch, serverFileSource: 'auto' }
                    : {}),
                });
              }}
            />
          );
        if ((field.key === 'maxPlayers' || field.key === 'pve') && gamePresetFor(values)) {
          const effective = effectiveGameConfig(configFor(values));
          return (
            <FormField
              field={{ ...field, helper: '来自所选游戏配置。' }}
              value={field.key === 'maxPlayers' ? String(effective.maxPlayers) : effective.pve}
              onChange={(value) => change({ [field.key]: value })}
              disabled
            />
          );
        }
      }}
      submitDisabled={(values) =>
        !selectedMaps.length ||
        (batch && (previewResult?.key !== previewKeyFor(values) || !previewResult.rows.length))
      }
      submitLabel={batch ? '批量创建' : '创建地图'}
    />
  );
}
