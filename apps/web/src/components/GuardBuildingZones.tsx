import { useEffect, useState } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { guardBuildingZoneSchema, instanceTarget, playerScope } from '@ark-control/common';
import type { GuardBuildingZone } from '@ark-control/common';
import { request } from '@/api';
import { useUiStore, useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';
import FormDialog from './FormDialog';
import Surface from './Surface';
import type { Field, FormValues } from './common';

type ZoneConfig = { revision: number; zones: GuardBuildingZone[] };
const axes = ['X', 'Y', 'Z'] as const;
const bounds = ['min', 'max'] as const;
const fields: Field[] = [
  { key: 'name', label: '区域名称', required: true, maxLength: 80 },
  ...axes.flatMap((axis) =>
    bounds.map((bound): Field => ({
      key: bound + axis,
      label: axis + (bound === 'min' ? ' 最小值' : ' 最大值'),
      kind: 'number',
      required: true,
    })),
  ),
];

function ZoneEditor({ instanceId }: { instanceId: string }) {
  const notify = useUiStore((state) => state.notify);
  const [config, setConfig] = useState<ZoneConfig | null>(null);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<number | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const endpoint = '/player-guard/building-zones/' + encodeURIComponent(instanceId);
  useEffect(() => {
    let active = true;
    void request<ZoneConfig>(endpoint).then(
      (value) => {
        if (active) setConfig(value);
      },
      (failure: Error) => {
        if (active) setError(failure.message);
      },
    );
    return () => {
      active = false;
    };
  }, [endpoint]);

  const save = async (zones: GuardBuildingZone[]) => {
    if (!config || saving) return;
    setSaving(true);
    setError('');
    try {
      setConfig(await request<ZoneConfig>(endpoint, 'PUT', { revision: config.revision, zones }));
      notify('已保存禁建区域', 'success');
    } finally {
      setSaving(false);
    }
  };
  const submit = async (values: FormValues) => {
    if (!config) return;
    const result = guardBuildingZoneSchema.safeParse({
      name: values.name,
      min: axes.map((axis) => Number(values['min' + axis])),
      max: axes.map((axis) => Number(values['max' + axis])),
    });
    if (!result.success) throw new Error(result.error.issues[0]?.message ?? '请填写有效坐标。');
    const zones = [...config.zones];
    if (typeof edit === 'number') zones[edit] = result.data;
    else zones.push(result.data);
    await save(zones);
  };
  const selected = typeof edit === 'number' ? config?.zones[edit] : undefined;
  const initial: FormValues = { name: selected?.name ?? '' };
  bounds.forEach((bound) =>
    axes.forEach((axis, index) => {
      initial[bound + axis] = selected ? String(selected[bound][index]) : '';
    }),
  );

  return (
    <Stack spacing={1.5}>
      {error && <Alert severity="error">{error}</Alert>}
      <Button
        sx={{ alignSelf: 'start' }}
        variant="outlined"
        disabled={!config || saving || config.zones.length >= 100}
        onClick={() => setEdit('new')}
      >
        添加禁建区域
      </Button>
      {config?.zones.map((zone, index) => (
        <Stack
          key={index}
          direction={{ xs: 'column', sm: 'row' }}
          gap={0.5}
          alignItems={{ sm: 'center' }}
          sx={{ p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}
        >
          <Box sx={{ flex: 1, overflowWrap: 'anywhere' }}>
            <Typography variant="subtitle2">{zone.name}</Typography>
            <Typography variant="body2" color="text.secondary">
              {axes.map((axis, i) => axis + ' ' + zone.min[i] + ' 至 ' + zone.max[i]).join(' · ')}
            </Typography>
          </Box>
          <Stack direction="row">
            <Button size="small" disabled={saving} onClick={() => setEdit(index)}>
              编辑
            </Button>
            <Button
              size="small"
              color="error"
              disabled={saving}
              onClick={() => {
                void save(config.zones.filter((_, i) => i !== index)).catch((failure: Error) =>
                  setError(failure.message),
                );
              }}
            >
              删除
            </Button>
          </Stack>
        </Stack>
      ))}
      {config && !config.zones.length && (
        <Typography variant="body2" color="text.secondary">
          此地图尚未设置禁建区域。
        </Typography>
      )}
      {edit !== null && (
        <FormDialog
          title={edit === 'new' ? '添加禁建区域' : '编辑禁建区域'}
          fields={fields}
          initial={initial}
          onClose={() => setEdit(null)}
          onSubmit={submit}
        />
      )}
    </Stack>
  );
}

export default function GuardBuildingZones({ scopeId }: { scopeId: string }) {
  const instances = useWorkspaceStore((state) => state.data?.instances);
  const can = useWorkspaceCan();
  const maps =
    instances?.filter(
      (map) => playerScope(map) === scopeId && can('maps.configure', instanceTarget(map)),
    ) ?? [];
  const [mapId, setMapId] = useState('');
  const map = maps.find(({ id }) => id === mapId) ?? maps[0];
  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      {map ? (
        <Stack spacing={2}>
          <TextField
            select
            label="地图"
            value={map.id}
            onChange={(event) => setMapId(event.target.value)}
          >
            {maps.map(({ id, name }) => (
              <MenuItem key={id} value={id}>
                {name}
              </MenuItem>
            ))}
          </TextField>
          <Typography variant="body2" color="text.secondary">
            输入地图内的游戏世界坐标（厘米）。新放置的建筑命中区域时会记录到异常日志。
          </Typography>
          <ZoneEditor key={map.id} instanceId={map.id} />
        </Stack>
      ) : (
        <Typography variant="body2" color="text.secondary">
          此互通组暂无可配置的地图。
        </Typography>
      )}
    </Surface>
  );
}
