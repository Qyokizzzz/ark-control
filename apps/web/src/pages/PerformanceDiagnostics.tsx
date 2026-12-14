import { useState } from 'react';
import {
  Box,
  Stack,
  Typography,
  MenuItem,
  TextField,
  ButtonBase,
  LinearProgress,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { performanceScopes } from '@ark-control/common';
import type { PerformanceCensus, PerformanceSample } from '@ark-control/common';
import { Surface } from '@/components';
import { clock, scopeTotals, coordinates } from './performance-metrics';

const layers = ['活跃恐龙', '活跃建筑', '活跃炮塔'];
function Density({ census }: { census: PerformanceCensus }) {
  const { t } = useTranslation();
  const [layer, setLayer] = useState<2 | 3 | 4>(2);
  const [chosen, setChosen] = useState('');
  const cells = [...census.cells].sort((a, b) => b[layer] - a[layer]);
  const current = cells.find((c) => coordinates(c) === chosen) ?? cells[0];
  const xs = cells.map((c) => c[0]),
    ys = cells.map((c) => c[1]);
  const minX = Math.min(...xs),
    minY = Math.min(...ys);
  const width = Math.max(...xs) - minX,
    height = Math.max(...ys) - minY;
  const scale = 84 / Math.max(width, height, 1);
  const max = Math.max(1, cells[0]?.[layer] ?? 0);
  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack gap={2}>
        <Stack
          direction="row"
          flexWrap="wrap"
          justifyContent="space-between"
          alignItems="center"
          gap={1}
        >
          <Typography variant="h5">{t('区域密度')}</Typography>
          <TextField
            select
            label={t('显示指标')}
            value={layer}
            sx={{ width: 184 }}
            onChange={(e) => {
              setLayer(Number(e.target.value) as 2 | 3 | 4);
              setChosen('');
            }}
          >
            {layers.map((name, i) => (
              <MenuItem key={name} value={i + 2}>
                {t(name)}
              </MenuItem>
            ))}
          </TextField>
        </Stack>
        <Stack direction="row" flexWrap="wrap" gap={2}>
          {layers.map((name, i) => (
            <Typography key={name} variant="body2">
              {t(name)} · {[census.dinos, census.structures, census.turrets][i]}
            </Typography>
          ))}
        </Stack>
        {current && (
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', sm: 'minmax(0,1fr) minmax(0,1fr)' },
              gap: 2,
              alignItems: 'center',
            }}
          >
            <Box
              sx={{
                maxWidth: 300,
                width: '100%',
                mx: 'auto',
                aspectRatio: '1',
                position: 'relative',
                borderRadius: 1,
                border: 1,
                borderColor: 'divider',
                backgroundImage:
                  'linear-gradient(#8882 1px,transparent 1px),linear-gradient(90deg,#8882 1px,transparent 1px)',
                backgroundSize: '10% 10%',
              }}
            >
              {cells.map((cell, i) => {
                const size = 10 + 22 * Math.sqrt(cell[layer] / max);
                return (
                  <ButtonBase
                    key={coordinates(cell)}
                    title={coordinates(cell) + ' · ' + cell[layer]}
                    aria-label={coordinates(cell) + ' · ' + cell[layer]}
                    onClick={() => setChosen(coordinates(cell))}
                    sx={{
                      position: 'absolute',
                      left: 50 + (cell[0] - minX - width / 2) * scale + '%',
                      top: 50 + (cell[1] - minY - height / 2) * scale + '%',
                      transform: 'translate(-50%,-50%)',
                      zIndex: current === cell ? 20 : cells.length - i,
                      borderRadius: '50%',
                      width: size,
                      height: size,
                      bgcolor: 'primary.main',
                      opacity: current === cell ? 1 : 0.25 + (0.55 * cell[layer]) / max,
                      outline: current === cell ? '2px solid' : 'none',
                      outlineOffset: 3,
                      color: 'primary.main',
                    }}
                  />
                );
              })}
            </Box>
            <Stack gap={1}>
              <TextField
                select
                fullWidth
                label={t('热点格中心')}
                value={coordinates(current)}
                onChange={(e) => setChosen(e.target.value)}
              >
                {cells.map((cell) => (
                  <MenuItem key={coordinates(cell)} value={coordinates(cell)}>
                    {coordinates(cell)} · {cell[layer]}
                  </MenuItem>
                ))}
              </TextField>
              {layers.map((name, i) => (
                <Stack key={name} direction="row" justifyContent="space-between">
                  <Typography color="text.secondary" variant="body2">
                    {t(name)}
                  </Typography>
                  <Typography variant="body2">{current[i + 2]}</Typography>
                </Stack>
              ))}
            </Stack>
          </Box>
        )}
        <Typography color="text.secondary" variant="body2">
          {t('扫描完成')} {clock.format(census.finishedAtMs)} · {t('耗时')}{' '}
          {(census.durationMs / 1000).toFixed(1)} s · {t('扫描对象')} {census.scanned} ·{' '}
          {t('未定位')} {census.unlocated} {census.truncated && t('部分格未计入')}
        </Typography>
        <Typography color="text.secondary" variant="body2">
          {t(
            '分帧估算活跃对象，含野生恐龙，建筑含炮塔。仅展示最多 12 个热点格，每格 5000 × 5000 世界单位，忽略高度。图示相对位置，坐标为格中心。',
          )}
        </Typography>
      </Stack>
    </Surface>
  );
}

function TurretActivity({ sample }: { sample: PerformanceSample }) {
  const { t } = useTranslation();
  const work = sample.turretWork;
  if (!work) return null;
  const parts = [
    ['搜索目标', work.search],
    ['开火处理', work.fire],
    ['碰撞检测', work.trace],
  ] as const;
  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack gap={2}>
        <Stack
          direction="row"
          flexWrap="wrap"
          gap={1}
          justifyContent="space-between"
          alignItems="center"
        >
          <Typography variant="h5">{t('炮塔负载')}</Typography>
          <Typography variant="body2" color="text.secondary">
            {clock.format(sample.recordedAtMs ?? sample.sampledAtMs)} ·{' '}
            {(sample.windowMs / 1000).toFixed(1)} s
          </Typography>
        </Stack>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', md: 'repeat(4,minmax(0,1fr))' },
            gap: 2,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {[
            ['炮塔更新占比', ((work.totalMs * 100) / sample.windowMs).toFixed(2) + '%'],
            ['炮塔单帧峰值', work.peakMs.toFixed(2) + ' ms'],
            ['单帧开火调用峰值', work.peakCalls?.toLocaleString() ?? '—'],
            ['暂停扫描帧数', work.pausedScans.toLocaleString()],
          ].map(([name, value]) => (
            <Box key={name}>
              <Typography color="text.secondary" variant="body2">
                {t(name!)}
              </Typography>
              <Typography variant="h6">{value}</Typography>
            </Box>
          ))}
        </Box>
        <Stack gap={1.25} sx={{ borderTop: 1, borderColor: 'divider', pt: 2 }}>
          {parts.map(([name, phase]) => (
            <Stack key={name} gap={0.6}>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                flexWrap="wrap"
                gap={1}
              >
                <Typography variant="body2">{t(name)}</Typography>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {phase
                    ? phase.calls.toLocaleString() +
                      ' ' +
                      t('次') +
                      ' · ' +
                      phase.ms.toFixed(2) +
                      ' ms'
                    : '—'}
                </Typography>
              </Stack>
              {phase && (
                <LinearProgress
                  variant="determinate"
                  value={work.totalMs ? Math.min(100, (phase.ms * 100) / work.totalMs) : 0}
                  sx={{ height: 3, borderRadius: 1 }}
                />
              )}
            </Stack>
          ))}
        </Stack>
        <Typography variant="caption" color="text.secondary">
          {t(
            '各阶段显示独占耗时和占炮塔总耗时的比例。开火调用次数不等于命中数。高负载时仅暂停区域密度扫描。',
          )}
        </Typography>
      </Stack>
    </Surface>
  );
}

export default function PerformanceDiagnostics({
  history,
  focus,
}: {
  history: PerformanceSample[];
  focus: PerformanceSample;
}) {
  const { t } = useTranslation();
  const rows = scopeTotals(history)
    .map((row) => {
      let time = 0,
        spent = 0;
      for (const sample of history) {
        const self = sample.scopes?.[row.key]?.selfMs;
        if (self !== undefined) {
          time += sample.windowMs;
          spent += self;
        }
      }
      return { ...row, share: time ? (100 * spent) / time : null };
    })
    .sort((a, b) => (b.share ?? -1) - (a.share ?? -1) || b.totalMs - a.totalMs);
  return (
    <>
      <TurretActivity sample={focus} />
      {focus.census && <Density census={focus.census} />}
      <Surface sx={{ p: { xs: 2, sm: 3 } }}>
        <Stack gap={1.5}>
          <Typography variant="h5">{t('任务计时')}</Typography>
          {rows.length > 0 && (
            <Box
              sx={{
                display: { xs: 'none', md: 'grid' },
                gridTemplateColumns: 'minmax(145px,1fr) repeat(4, auto)',
                '& .MuiTypography-root': { whiteSpace: 'nowrap' },
                overflowX: 'auto',
                gap: 1.75,
                py: 1,
                whiteSpace: 'nowrap',
                textAlign: 'right',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {['任务', '独占时间占比', '调用次数', '累计耗时', '单次最长'].map((name, i) => (
                <Typography
                  variant="body2"
                  key={name}
                  color="text.secondary"
                  textAlign={i ? 'right' : 'left'}
                >
                  {t(name)}
                </Typography>
              ))}
              {rows.flatMap(({ key, share, calls, totalMs, maxMs }) => [
                <Typography
                  key={key}
                  title={performanceScopes[key][1]}
                  variant="body2"
                  textAlign="left"
                >
                  {t(performanceScopes[key][0])}
                </Typography>,
                <Box key={key + 'share'}>
                  {share === null ? (
                    '—'
                  ) : (
                    <>
                      <Typography variant="body2">{share.toFixed(2)}%</Typography>
                      <LinearProgress
                        variant="determinate"
                        value={Math.min(100, share)}
                        sx={{ height: 2, mt: 0.5 }}
                      />
                    </>
                  )}
                </Box>,
                <Typography key={key + 'calls'} variant="body2">
                  {calls.toLocaleString()}
                </Typography>,
                <Typography key={key + 'total'} variant="body2">
                  {totalMs.toFixed(2)} ms
                </Typography>,
                <Typography key={key + 'max'} variant="body2">
                  {maxMs.toFixed(2)} ms
                </Typography>,
              ])}
            </Box>
          )}
          <Stack sx={{ display: { xs: 'flex', md: 'none' } }} gap={1.25}>
            {rows.map(({ key, share, calls, totalMs, maxMs }) => (
              <Box key={key} sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
                <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                  <Typography variant="body2">{t(performanceScopes[key][0])}</Typography>
                  {share !== null && (
                    <Typography color="primary.main" variant="body2">
                      {share.toFixed(2)}%
                    </Typography>
                  )}
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  {calls.toLocaleString()} {t('次')} · {t('累计')} {totalMs.toFixed(1)} ms ·{' '}
                  {t('最长')} {maxMs.toFixed(1)} ms
                </Typography>
              </Box>
            ))}
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {rows.length
              ? t(
                  '占比按采样时长计算，扣除已监测的嵌套调用。累计耗时可重叠。网络仅测建筑相关性与移动数据收集，存档不含异步写盘。',
                )
              : t('基础版不记录函数耗时。仅在测试地图安装 Diagnostic 诊断版后查看任务计时。')}
          </Typography>
        </Stack>
      </Surface>
    </>
  );
}
