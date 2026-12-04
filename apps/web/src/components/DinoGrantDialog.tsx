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
  Stack,
  TextField,
  Typography,
  createFilterOptions,
} from '@mui/material';
import { Link as RouterLink } from 'react-router';
import {
  DINO_GRANT_STAT_MAX,
  createOperationId,
  dinoGrantOutcomeLabels,
  dinoGrantSpecies,
  dinoLevel,
  dinoStatLabels,
  playerDinoGrantInputSchema,
} from '@ark-control/common';
import type { DinoStats, ManagedPlayer } from '@ark-control/common';
import { request } from '@/api';
import { useGrantInspection } from './useGrantInspection';

type Species = (typeof dinoGrantSpecies)[number];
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

export default function DinoGrantDialog({
  player,
  installed,
  onClose,
  onQueued,
}: {
  player: ManagedPlayer;
  installed: boolean;
  onClose: () => void;
  onQueued: () => void;
}) {
  const [species, setSpecies] = useState<Species | null>(null);
  const [stats, setStats] = useState<DinoStats>(zero);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastRequest = useRef<{ value: string; id: string } | null>(null);
  const { scopeId, steamId } = player;
  const inspection = useGrantInspection(
    species ? { kind: 'dino-info', scopeId, steamId, speciesId: species.id } : null,
    [...player.onlineMaps].sort().join(',') || player.lastMapId || player.scopeId,
  );
  const profile = inspection.value?.profile;
  const soulPluginOutdated = species?.mapCapExempt && profile && profile.mode !== 'soul';
  const level = profile?.fixedLevel ?? dinoLevel(stats);
  const budget = profile?.pointBudget ?? 0;
  const remaining = budget - (dinoLevel(stats) - 1);
  const invalid =
    profile &&
    Object.entries(stats).some(
      ([stat, value]) =>
        !Number.isInteger(value) ||
        value < 0 ||
        value > DINO_GRANT_STAT_MAX ||
        (value > 0 && !profile.stats.includes(stat as keyof DinoStats)),
    );
  const inspectionError =
    inspection.error ||
    (soulPluginOutdated && '请在目标地图安装支持泰坦灵魂球发放的新版插件。') ||
    (inspection.value?.status === 'failed' &&
      (inspection.value.outcome === 'level-limit'
        ? species?.mapCapExempt
          ? '请在目标地图更新恐龙与物资发放插件后重试。'
          : '此地图生效的等级上限不足以发放所选生物。'
        : dinoGrantOutcomeLabels[inspection.value.outcome as keyof typeof dinoGrantOutcomeLabels]));
  const target =
    profile && species && inspection.value && !soulPluginOutdated
      ? {
          speciesId: species.id,
          stats,
          scopeId,
          steamId,
          inspectionId: inspection.value.id,
        }
      : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || !target || invalid || remaining < 0) return;
    setSubmitting(true);
    setError(null);
    const value = JSON.stringify({ speciesId: target.speciesId, stats, scopeId, steamId });
    if (lastRequest.current?.value !== value)
      lastRequest.current = { value, id: createOperationId() };
    try {
      const body = playerDinoGrantInputSchema.parse({
        ...target,
        idempotencyKey: lastRequest.current.id,
      });
      await request('/management/dino-grants', 'POST', body);
      onQueued();
    } catch (failure) {
      if (failure instanceof Error && failure.cause === 'GRANT_PROFILE_EXPIRED') inspection.retry();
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
              {player.name} · SteamID {steamId}
            </Typography>
            {!installed && (
              <Alert severity="info">
                请先为目标地图安装发放插件。{' '}
                <Link
                  component={RouterLink}
                  to={'/instances/plugins?scopeId=' + encodeURIComponent(scopeId)}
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
            <TextField
              label="物种等级上限"
              value={
                species?.mapCapExempt
                  ? species.fixedLevel
                  : profile
                    ? (profile.effectiveCap ?? '地图上限关闭')
                    : ''
              }
              disabled
              helperText={
                species?.mapCapExempt
                  ? '灭绝泰坦采用固定等级，忽略地图等级上限。'
                  : profile
                    ? (inspection.value?.mapName ?? '目标地图') +
                      ' · 基础值 ' +
                      profile.mapCap +
                      ' · 物种偏移 ' +
                      profile.speciesOffset +
                      ' · 预留升级 ' +
                      profile.reservedLevels +
                      ' 级'
                    : inspection.loading
                      ? '正在读取目标地图的生效配置…'
                      : '选择物种后读取目标地图的当前上限。'
              }
            />
            {profile && (
              <Button
                size="small"
                onClick={() => {
                  setStats(zero);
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
            {profile && !soulPluginOutdated && (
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
                      {profile.stats.map((stat) => {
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
                            slotProps={{ htmlInput: { min: 0, max: DINO_GRANT_STAT_MAX, step: 1 } }}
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
                {!player.onlineMaps.length && (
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
                      ? '装有 2250 级泰坦的 Dino Storage v2 灵魂球会发到这名玩家的背包。'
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
          <Button
            type="submit"
            variant="contained"
            disabled={!target || Boolean(invalid) || remaining < 0 || submitting}
          >
            {submitting ? '正在提交…' : '确定'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
