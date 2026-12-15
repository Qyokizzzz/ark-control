import { useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
  createFilterOptions,
} from '@mui/material';
import { Link as RouterLink } from 'react-router';
import {
  DINO_GRANT_STAT_MAX,
  STRYDER_SPECIES_ID,
  defaultStryderRigs,
  stryderBodyRigs,
  stryderHeadRigs,
  createOperationId,
  dinoGrantOutcomeLabels,
  dinoGrantSpecies,
  dinoLevel,
  dinoStatLabels,
  playerDinoGrantInputSchema,
  previewDinoGrant,
} from '@ark-control/common';
import type {
  DinoGrantOutcome,
  DinoGrantProfile,
  DinoStats,
  GrantInspectionView,
  ManagedPlayer,
  PlayerLotteryPrize,
  StryderRigs,
} from '@ark-control/common';
import { request } from '@/api';
import { readGrantInspection, useGrantInspection } from './useGrantInspection';

type Species = (typeof dinoGrantSpecies)[number];
type DinoPrizeFields = Pick<
  Extract<PlayerLotteryPrize, { kind: 'dino' }>,
  'speciesId' | 'stats' | 'female' | 'stryderRigs'
>;
type DinoGrantDialogProps = { onClose: () => void } & (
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
      onPrize: (prize: DinoPrizeFields) => void;
      initial?: DinoPrizeFields;
    }
);
const zero: DinoStats = {
  health: 0,
  stamina: 0,
  oxygen: 0,
  food: 0,
  weight: 0,
  melee: 0,
  speed: 0,
  crafting: 0,
};
const filterSpecies = createFilterOptions<Species>({
  stringify: ({ name, id }) => name + ' ' + id,
});

const invalidStats = (stats: DinoStats, profile: DinoGrantProfile) =>
  Object.entries(stats).some(
    ([stat, value]) =>
      !Number.isInteger(value) ||
      value < 0 ||
      value > DINO_GRANT_STAT_MAX ||
      (value > 0 && !profile.stats.includes(stat as keyof DinoStats)),
  );

export default function DinoGrantDialog({
  player,
  installed,
  onClose,
  onQueued,
  onPrize,
  initial,
}: DinoGrantDialogProps) {
  const [species, setSpecies] = useState<Species | null>(
    () => dinoGrantSpecies.find((entry) => entry.id === initial?.speciesId) ?? null,
  );
  const [stats, setStats] = useState<DinoStats>(() => ({ ...(initial?.stats ?? zero), speed: 0 }));
  const [female, setFemale] = useState(initial?.female ?? false);
  const [stryderRigs, setStryderRigs] = useState<StryderRigs>(
    initial?.stryderRigs ?? defaultStryderRigs,
  );
  const isStryder = species?.id === STRYDER_SPECIES_ID;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verified, setVerified] = useState<{ key: string; result: GrantInspectionView }>();
  const lastRequest = useRef<{ value: string; id: string } | null>(null);
  const location =
    player && ([...player.onlineMaps].sort().join(',') || player.lastMapId || player.scopeId);
  const inspection = useGrantInspection(
    installed && player
      ? { kind: 'dino-map-info', scopeId: player.scopeId, steamId: player.steamId }
      : null,
    location ?? '',
  );
  const mapRules = inspection.value?.mapRules;
  const profileKey = `${inspection.value?.id ?? ''}/${species?.id ?? ''}`;
  const checked = verified?.key === profileKey ? verified.result : undefined;
  const profile =
    checked?.profile ??
    (species && (onPrize || mapRules) ? previewDinoGrant(species, mapRules?.mapCap ?? 0) : null);
  const soulMissing = species?.mode === 'soul' && mapRules && !mapRules.soulStorageAvailable;
  const capTooLow =
    profile &&
    profile.effectiveCap !== null &&
    (profile.fixedLevel
      ? profile.fixedLevel > profile.effectiveCap
      : profile.effectiveCap <= profile.reservedLevels);
  const level = profile?.fixedLevel ?? dinoLevel(stats);
  const budget = profile?.pointBudget ?? 0;
  const remaining = budget - (dinoLevel(stats) - 1);
  const invalid = profile && invalidStats(stats, profile);
  const inspectionError =
    inspection.error ||
    (inspection.value?.status === 'failed' &&
      (inspection.value.outcome === 'plugin-unavailable'
        ? '请在目标地图安装新版恐龙与物资发放插件并重启地图。'
        : '暂时无法读取目标地图的等级配置。'));
  const canSubmit = Boolean(
    species && profile && !capTooLow && !soulMissing && !invalid && remaining >= 0,
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || !species || !profile || !canSubmit) return;
    const selection = { speciesId: species.id, stats, female, ...(isStryder && { stryderRigs }) };
    if (onPrize) {
      onPrize(selection);
      return;
    }
    const { scopeId, steamId } = player;
    setSubmitting(true);
    setError(null);
    const target = { ...selection, scopeId, steamId };
    const value = JSON.stringify(target);
    if (lastRequest.current?.value !== value)
      lastRequest.current = { value, id: createOperationId() };
    try {
      const result =
        checked ??
        (await readGrantInspection({ kind: 'dino-info', scopeId, steamId, speciesId: species.id }));
      const actual = result.profile;
      if (result.status !== 'succeeded' || !actual)
        throw new Error(
          dinoGrantOutcomeLabels[result.outcome as DinoGrantOutcome] ??
            '无法确认所选生物的发放规则。',
        );
      if (actual.mode !== species.mode || actual.fixedLevel !== (species.fixedLevel || null))
        throw new Error('请在目标地图安装新版恐龙与物资发放插件并重启地图。');
      setVerified({ key: profileKey, result });
      if (invalidStats(stats, actual) || dinoLevel(stats) - 1 > actual.pointBudget) {
        setStats((current) => {
          const next = { ...zero };
          for (const stat of actual.stats) next[stat] = current[stat];
          return next;
        });
        throw new Error('游戏返回的可用属性或总点数与预览不同，请核对当前数值后重新提交。');
      }
      const body = playerDinoGrantInputSchema.parse({
        ...target,
        inspectionId: result.id,
        idempotencyKey: lastRequest.current.id,
      });
      await request('/management/dino-grants', 'POST', body);
      onQueued();
    } catch (failure) {
      if (failure instanceof Error && failure.cause === 'GRANT_PROFILE_EXPIRED')
        setVerified(undefined);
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
      aria-labelledby="dino-grant-title"
    >
      <Box
        component="form"
        noValidate
        onSubmit={(event) => void submit(event)}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
      >
        <DialogTitle id="dino-grant-title">添加恐龙</DialogTitle>
        <DialogContent>
          <Stack gap={2.25} sx={{ pt: 1 }}>
            <Typography variant="body2" color="text.secondary">
              {player
                ? `${player.name} · SteamID ${player.steamId}`
                : '中奖后按玩家所在地图的等级规则校验并发放。'}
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
            <Autocomplete
              value={species}
              options={dinoGrantSpecies}
              filterOptions={filterSpecies}
              getOptionLabel={(option) => option.name}
              getOptionKey={(option) => option.id}
              isOptionEqualToValue={(option, selected) => option.id === selected.id}
              onChange={(_event, option) => {
                setSpecies(option);
                setFemale(false);
                setStryderRigs(defaultStryderRigs);
                setVerified(undefined);
                setStats(zero);
                setError(null);
              }}
              renderOption={(props, option) => {
                const { key, ...attributes } = props;
                return (
                  <li key={key} {...attributes}>
                    <Stack>
                      {option.name}
                      {!option.standardGrant && (
                        <Typography variant="caption" color="text.secondary">
                          此变体无法作为普通驯养生物发放
                        </Typography>
                      )}
                    </Stack>
                  </li>
                );
              }}
              disabled={submitting}
              renderInput={(params) => <TextField {...params} label="恐龙种类" />}
            />
            <Stack direction="row" alignItems="center" justifyContent="space-between" gap={2}>
              <Box>
                <Typography variant="body2">性别</Typography>
                <Typography variant="caption" color="text.secondary">
                  无性别生物会忽略此设置
                </Typography>
              </Box>
              <Stack direction="row" alignItems="center">
                <Typography color={female ? 'text.secondary' : 'primary'}>公</Typography>
                <Switch
                  checked={female}
                  disabled={submitting}
                  onChange={(event) => setFemale(event.target.checked)}
                  slotProps={{ input: { 'aria-label': '恐龙性别，关闭为公，开启为母' } }}
                />
                <Typography color={female ? 'primary' : 'text.secondary'}>母</Typography>
              </Stack>
            </Stack>
            {isStryder && (
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  fullWidth
                  select
                  label="头部配件"
                  value={stryderRigs.head}
                  onChange={(event) =>
                    setStryderRigs((current) => ({
                      ...current,
                      head: Number(event.target.value),
                    }))
                  }
                  disabled={submitting}
                >
                  {stryderHeadRigs.map((label, index) => (
                    <MenuItem key={label} value={index}>
                      {label}
                    </MenuItem>
                  ))}
                </TextField>
                <TextField
                  fullWidth
                  select
                  label="身体配件"
                  value={stryderRigs.body}
                  onChange={(event) =>
                    setStryderRigs((current) => ({
                      ...current,
                      body: Number(event.target.value),
                    }))
                  }
                  disabled={submitting}
                >
                  {stryderBodyRigs.map((label, index) => (
                    <MenuItem key={label} value={index}>
                      {label}
                    </MenuItem>
                  ))}
                </TextField>
              </Stack>
            )}
            <TextField
              label="物种等级上限"
              value={
                profile
                  ? (profile.fixedLevel ??
                    profile.effectiveCap ??
                    (onPrize ? '由获奖地图决定' : '地图上限关闭'))
                  : species?.fixedLevel || ''
              }
              disabled
              helperText={
                species?.mapCapExempt
                  ? '灭绝泰坦采用固定等级，忽略地图等级上限。'
                  : onPrize
                    ? '此处显示物种预览，实际发放按目标地图配置校验。'
                    : profile
                      ? (checked?.mapName ?? inspection.value?.mapName ?? '目标地图') +
                        ' · 基础值 ' +
                        profile.mapCap +
                        ' · 物种偏移 ' +
                        profile.speciesOffset +
                        ' · 预留升级 ' +
                        profile.reservedLevels +
                        ' 级'
                      : inspection.loading
                        ? '正在读取目标地图的生效配置…'
                        : '选择物种以查看等级上限。'
              }
            />
            {mapRules && (
              <Button
                size="small"
                onClick={() => {
                  setStats(zero);
                  setVerified(undefined);
                  setError(null);
                  inspection.retry();
                }}
                sx={{ alignSelf: 'start' }}
                disabled={submitting}
              >
                重新读取等级规则
              </Button>
            )}
            {inspectionError && (
              <Alert
                severity="warning"
                action={
                  <Button size="small" onClick={inspection.retry}>
                    重试
                  </Button>
                }
              >
                {inspectionError}
              </Alert>
            )}
            {capTooLow && (
              <Alert severity="warning">
                此地图生效的等级上限为 {profile.effectiveCap}，不足以发放所选生物。
              </Alert>
            )}
            {soulMissing && (
              <Alert severity="warning">{dinoGrantOutcomeLabels['soul-mod-unavailable']}</Alert>
            )}
            {profile && (
              <>
                {profile.fixedLevel ? (
                  <Typography variant="body2">
                    固定 Lv.{profile.fixedLevel}，使用游戏的默认属性。
                  </Typography>
                ) : (
                  <>
                    <Box
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                        gap: 2,
                      }}
                    >
                      {profile.stats
                        .filter((stat) => stat !== 'speed')
                        .map((stat) => {
                          const wrong =
                            !Number.isInteger(stats[stat]) ||
                            stats[stat] < 0 ||
                            stats[stat] > DINO_GRANT_STAT_MAX;
                          return (
                            <TextField
                              key={stat}
                              type="number"
                              label={dinoStatLabels[stat]}
                              value={stats[stat]}
                              onChange={(event) =>
                                setStats((current) => ({
                                  ...current,
                                  [stat]: Number(event.target.value),
                                }))
                              }
                              error={wrong}
                              helperText={wrong ? '请输入 0～254 的整数。' : undefined}
                              slotProps={{
                                htmlInput: { min: 0, max: DINO_GRANT_STAT_MAX, step: 1 },
                              }}
                              disabled={submitting}
                            />
                          );
                        })}
                    </Box>
                    <Stack direction="row" flexWrap="wrap" gap={2}>
                      <Typography color={remaining < 0 ? 'error' : 'text.primary'}>
                        剩余属性点 {invalid ? '—' : remaining} / {budget}
                      </Typography>
                      <Typography>生成等级 {invalid ? '—' : level}</Typography>
                    </Stack>
                  </>
                )}
                {player && !player.onlineMaps.length && (
                  <Typography variant="body2" color="text.secondary">
                    玩家上线后发放，届时会再次核对实际所在地图的等级规则。
                  </Typography>
                )}
                {profile.mode === 'spawn' ? (
                  <Alert severity="info">
                    此物种无法装入低温舱。它会在目标玩家附近生成，请先让玩家留出安全空间。
                  </Alert>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    {profile.mode === 'soul'
                      ? '装有该生物的 Dino Storage v2 灵魂球会发到玩家背包。'
                      : '低温舱会发到玩家背包。'}
                  </Typography>
                )}
              </>
            )}
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button type="submit" variant="contained" disabled={!canSubmit || submitting}>
            {submitting ? '正在提交…' : '确定'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
