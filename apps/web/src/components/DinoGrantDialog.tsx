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
import { useTranslation } from 'react-i18next';
import {
  DINO_DEFAULT_LEVEL_CAP,
  DINO_GRANT_LEVEL_CAP_MAX,
  DINO_GRANT_STAT_MAX,
  createOperationId,
  dinoGrantSpecies,
  dinoGrantSpecSchema,
  dinoLevel,
  dinoPointBudget,
  dinoStatKeys,
  dinoStatLabels,
} from '@ark-control/common';
import type { DinoGrantView, DinoStats, ManagedPlayer } from '@ark-control/common';
import { request } from '@/api';

type Species = (typeof dinoGrantSpecies)[number];
const emptyStats: DinoStats = {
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
  const { t } = useTranslation();
  const [species, setSpecies] = useState<Species | null>(null);
  const [cap, setCap] = useState(String(DINO_DEFAULT_LEVEL_CAP));
  const [stats, setStats] = useState<DinoStats>(emptyStats);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastRequest = useRef<{ value: string; id: string } | null>(null);
  const levelCap = Number(cap);
  const level = dinoLevel(stats);
  const budget = dinoPointBudget(levelCap);
  const remaining = budget - level + 1;
  const validCap =
    Number.isInteger(levelCap) && levelCap > 0 && levelCap <= DINO_GRANT_LEVEL_CAP_MAX;
  const spec = dinoGrantSpecSchema.safeParse({ speciesId: species?.id ?? '', levelCap, stats });
  const invalidStats = species?.stats.some(
    (key) => !Number.isInteger(stats[key]) || stats[key] < 0 || stats[key] > DINO_GRANT_STAT_MAX,
  );
  const aboveCap = validCap && !invalidStats && level > levelCap;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || !spec.success) return;
    setSubmitting(true);
    setError(null);
    const body = { ...spec.data, scopeId: player.scopeId, steamId: player.steamId };
    const value = JSON.stringify(body);
    if (lastRequest.current?.value !== value)
      lastRequest.current = { value, id: createOperationId() };
    try {
      await request<DinoGrantView>('/management/dino-grants', 'POST', {
        ...body,
        idempotencyKey: lastRequest.current.id,
      });
      onQueued();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('操作失败。'));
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
        <DialogTitle id="dino-grant-title">{t('添加恐龙')}</DialogTitle>
        <DialogContent>
          <Stack gap={2.25} sx={{ pt: 1 }}>
            <Typography variant="body2" color="text.secondary">
              {player.name} · SteamID {player.steamId}
            </Typography>
            {!installed && (
              <Alert severity="info">
                {t('请在玩家会进入的地图安装恐龙发放插件。')}{' '}
                <Link
                  component={RouterLink}
                  to={'/instances/plugins?scopeId=' + encodeURIComponent(player.scopeId)}
                >
                  {t('服务端插件')}
                </Link>
              </Alert>
            )}
            <Autocomplete
              value={species}
              options={dinoGrantSpecies}
              filterOptions={filterSpecies}
              getOptionLabel={(option) => option.name}
              isOptionEqualToValue={(option, selected) => option.id === selected.id}
              onChange={(_event, option) => {
                setSpecies(option);
                setStats(emptyStats);
                setCap(String(DINO_DEFAULT_LEVEL_CAP));
              }}
              disabled={submitting}
              renderInput={(params) => <TextField {...params} label={t('恐龙种类')} />}
            />
            <TextField
              type="number"
              label={t('物种等级上限')}
              value={cap}
              onChange={(event) => setCap(event.target.value)}
              error={!validCap || aboveCap}
              helperText={t(
                !validCap
                  ? '请输入有效的等级上限。'
                  : aboveCap
                    ? '生成等级超过所填的物种等级上限。'
                    : '按目标服填写。高于 500 的等级计入额外属性点。',
              )}
              slotProps={{ htmlInput: { min: 1, max: DINO_GRANT_LEVEL_CAP_MAX, step: 1 } }}
              disabled={!species || submitting}
            />
            {!!species && (
              <>
                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                    gap: 2,
                  }}
                >
                  {dinoStatKeys
                    .filter((key) => species.stats.includes(key))
                    .map((key) => {
                      const invalid =
                        !Number.isInteger(stats[key]) ||
                        stats[key] < 0 ||
                        stats[key] > DINO_GRANT_STAT_MAX;
                      return (
                        <TextField
                          key={key}
                          type="number"
                          label={t(dinoStatLabels[key])}
                          value={stats[key]}
                          onChange={(event) => {
                            const value = Number(event.target.value);
                            setStats((current) => ({ ...current, [key]: value }));
                          }}
                          error={invalid}
                          helperText={invalid ? t('请输入 0–254 的整数。') : undefined}
                          slotProps={{ htmlInput: { min: 0, max: DINO_GRANT_STAT_MAX, step: 1 } }}
                          disabled={submitting}
                        />
                      );
                    })}
                </Box>
                <Stack direction="row" flexWrap="wrap" gap={2}>
                  <Typography color={remaining < 0 ? 'error' : 'text.primary'}>
                    {t('剩余属性点 {{remaining}} / {{budget}}', {
                      remaining: validCap && !invalidStats ? remaining : '—',
                      budget: validCap ? budget : '—',
                    })}
                  </Typography>
                  <Typography color={aboveCap ? 'error' : 'text.primary'}>
                    {t('生成等级 {{level}}', { level: invalidStats ? '—' : level })}
                  </Typography>
                </Stack>
                <Typography variant="body2" color="text.secondary">
                  {t('低温舱会发到玩家背包。玩家离线时，等上线后发放。')}
                </Typography>
              </>
            )}
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={submitting}>
            {t('取消')}
          </Button>
          <Button type="submit" variant="contained" disabled={!spec.success || submitting}>
            {t(submitting ? '正在提交…' : '确定')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
