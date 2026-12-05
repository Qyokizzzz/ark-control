import { useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  TextField,
  Typography,
  createFilterOptions,
} from '@mui/material';
import { Link as RouterLink } from 'react-router';
import {
  createOperationId,
  GAME_ITEM_QUANTITY_MAX,
  getMaterialGrantItem,
  materialGrantEstimate,
  materialGrantItems,
  PLAYER_INVENTORY_SLOTS,
} from '@ark-control/common';
import type { ManagedPlayer, PlayerLotteryPrize } from '@ark-control/common';
import { request } from '@/api';
import { useGrantInspection } from './useGrantInspection';

type Material = (typeof materialGrantItems)[number];
type MaterialPrizeFields = Pick<
  Extract<PlayerLotteryPrize, { kind: 'materials' }>,
  'itemIds' | 'quantity'
>;
type MaterialGrantDialogProps = { onClose: () => void } & (
  | {
      player: ManagedPlayer;
      installed: boolean;
      onQueued: () => void;
      onPrize?: never;
      initial?: never;
    }
  | {
      player?: never;
      installed?: never;
      onQueued?: never;
      onPrize: (prize: MaterialPrizeFields) => void;
      initial?: MaterialPrizeFields;
    }
);
const resources = materialGrantItems.filter((item) => item.category === 'resource');
const structures = materialGrantItems.filter((item) => item.category === 'structure');
const filterMaterials = createFilterOptions<Material>({
  stringify: ({ name, id }) => name + ' ' + id,
});
const format = new Intl.NumberFormat('zh-CN');

function MaterialSelect({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: Material[];
  value: Material[];
  onChange: (value: Material[]) => void;
  disabled: boolean;
}) {
  return (
    <Autocomplete
      multiple
      disableCloseOnSelect
      limitTags={3}
      options={options}
      value={value}
      onChange={(_event, next) => onChange(next)}
      filterOptions={filterMaterials}
      getOptionLabel={(option) => option.name}
      getOptionKey={(option) => option.id}
      isOptionEqualToValue={(option, selected) => option.id === selected.id}
      disabled={disabled}
      renderInput={(params) => <TextField {...params} label={label} />}
      renderOption={(props, option, { selected }) => {
        const { key, ...attributes } = props;
        return (
          <li key={key} {...attributes}>
            <Checkbox
              size="small"
              checked={selected}
              tabIndex={-1}
              disableRipple
              sx={{ mr: 1, p: 0.5 }}
            />
            {option.name}
          </li>
        );
      }}
    />
  );
}

export default function MaterialGrantDialog({
  player,
  installed,
  onClose,
  onQueued,
  onPrize,
  initial,
}: MaterialGrantDialogProps) {
  const [rawResources, selectResources] = useState(() =>
    resources.filter((item) => initial?.itemIds.includes(item.id)),
  );
  const [rawStructures, selectStructures] = useState(() =>
    structures.filter((item) => initial?.itemIds.includes(item.id)),
  );
  const [rawQuantity, setQuantity] = useState(String(initial?.quantity ?? 1));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retryKey = useRef<{ payload: string; id: string } | null>(null);
  const ids = [...rawResources, ...rawStructures].map((item) => item.id).sort();
  const quantity = Number(rawQuantity);
  const valid = Number.isInteger(quantity) && quantity >= 1 && quantity <= GAME_ITEM_QUANTITY_MAX;
  const inspection = useGrantInspection(
    ids.length && player
      ? { kind: 'materials-info', scopeId: player.scopeId, steamId: player.steamId, itemIds: ids }
      : null,
    player ? [...player.onlineMaps].sort().join(',') || player.lastMapId || player.scopeId : '',
  );
  const stacks = inspection.value?.stacks ?? [];
  const estimate = materialGrantEstimate(stacks, ids, valid ? quantity : 0);
  const warnings = stacks.filter(({ stack }) => stack === null);
  const singleConfirmedStack =
    ids.length === 1 ? stacks.find((row) => row.id === ids[0])?.stack : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || !ids.length || !valid) return;
    if (onPrize) {
      onPrize({ itemIds: ids, quantity });
      return;
    }
    const { scopeId, steamId } = player;
    setSubmitting(true);
    setError(null);
    const body = { scopeId, steamId, itemIds: ids, quantity };
    const payload = JSON.stringify(body);
    if (retryKey.current?.payload !== payload)
      retryKey.current = { payload, id: createOperationId() };
    try {
      await request('/management/dino-grants/materials', 'POST', {
        ...body,
        idempotencyKey: retryKey.current.id,
      });
      onQueued();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '发放请求提交失败。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={submitting ? undefined : onClose}
      aria-labelledby="material-grant-title"
    >
      <Box
        component="form"
        noValidate
        onSubmit={(event) => void submit(event)}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
      >
        <DialogTitle id="material-grant-title">添加物资</DialogTitle>
        <DialogContent>
          <Stack gap={2.25} sx={{ pt: 1 }}>
            <Typography variant="body2" color="text.secondary">
              {player
                ? `${player.name} · SteamID ${player.steamId}`
                : '中奖后按所在地图的堆叠规则发放，数量过大时可能无法全部接收。'}
            </Typography>
            {player && !installed && (
              <Alert severity="info">
                请先为目标地图安装发放插件。{' '}
                <Link
                  component={RouterLink}
                  to={'/instances/plugins?scopeId=' + encodeURIComponent(player.scopeId)}
                >
                  服务端插件
                </Link>
              </Alert>
            )}
            <MaterialSelect
              label="基础物资"
              options={resources}
              value={rawResources}
              onChange={selectResources}
              disabled={submitting}
            />
            <MaterialSelect
              label="建材"
              options={structures}
              value={rawStructures}
              onChange={selectStructures}
              disabled={submitting}
            />
            <TextField
              label="每种数量"
              type="number"
              value={rawQuantity}
              onChange={(event) => setQuantity(event.target.value)}
              error={!valid}
              helperText={
                valid ? '每一种选中的物资都按此数量发放。' : '请输入 1～2,147,483,647 的整数。'
              }
              slotProps={{ htmlInput: { min: 1, max: GAME_ITEM_QUANTITY_MAX, step: 1 } }}
              disabled={submitting}
            />
            {player && ids.length > 0 && (
              <Stack gap={0.75} aria-live="polite">
                {inspection.loading && (
                  <Typography color="text.secondary" variant="body2">
                    正在读取目标地图的堆叠数…
                  </Typography>
                )}
                {!inspection.loading && !stacks.length && (
                  <Typography color="text.secondary" variant="body2">
                    {inspection.error ?? '暂未取得目标地图的堆叠数。'}
                  </Typography>
                )}
                {!inspection.loading && !stacks.length && (
                  <Button size="small" onClick={inspection.retry} sx={{ alignSelf: 'start' }}>
                    重新读取堆叠数
                  </Button>
                )}
                {inspection.value?.mapName && stacks.length > 0 && (
                  <Typography variant="body2" color="text.secondary">
                    堆叠规则来自 {inspection.value.mapName}。
                  </Typography>
                )}
                {!player.onlineMaps.length && (
                  <Typography variant="body2" color="text.secondary">
                    玩家上线后按实际所在地图的堆叠规则发放。
                  </Typography>
                )}
                {valid && estimate.slots > 0 && (
                  <Typography
                    variant="body2"
                    color={
                      estimate.slots > PLAYER_INVENTORY_SLOTS ? 'warning.main' : 'text.secondary'
                    }
                  >
                    {estimate.unknown ? '已确认的物资预计至少占用' : '本次预计占用'}{' '}
                    {format.format(estimate.slots)} / {PLAYER_INVENTORY_SLOTS} 格。
                    {singleConfirmedStack
                      ? ' 每组 ' +
                        format.format(singleConfirmedStack) +
                        '，299 格可放 ' +
                        format.format(singleConfirmedStack * PLAYER_INVENTORY_SLOTS) +
                        ' 个。'
                      : ''}
                  </Typography>
                )}
                {estimate.slots > PLAYER_INVENTORY_SLOTS && (
                  <Alert severity="warning">
                    预计超过 299 格，可能导致角色黑包或部分物资接收不到。
                  </Alert>
                )}
                {warnings.length > 0 && (
                  <Alert severity="warning">
                    当前地图未找到{' '}
                    {warnings.map(({ id }) => getMaterialGrantItem(id)?.name ?? id).join('、')}。
                  </Alert>
                )}
              </Stack>
            )}
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button type="submit" variant="contained" disabled={!ids.length || !valid || submitting}>
            {submitting ? '正在提交…' : '确定'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
