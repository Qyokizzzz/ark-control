import { useState } from 'react';
import { Box, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { PerformanceSample } from '@ark-control/common';
import { Surface } from '@/components';
import { analyzeWindows, clock, trendMetrics as metrics, trendPoints } from './performance-metrics';
import type { Metric } from './performance-metrics';

export default function PerformanceTrend({
  history,
  replay = false,
  focusTime,
}: {
  history: PerformanceSample[];
  replay?: boolean;
  focusTime?: number;
}) {
  const { t } = useTranslation();
  const [metric, setMetric] = useState<Metric>('fps');
  const [cursor, setCursor] = useState<number>();
  const { top, points } = trendPoints(history, metric);
  const { busyPercent, slowFrames, worst } = analyzeWindows(history);
  const focus =
    cursor === undefined
      ? (points.find((item) => item.time === focusTime) ?? points.at(-1))
      : points.reduce(
          (best, item) =>
            !best || Math.abs(item.x - cursor) < Math.abs(best.x - cursor) ? item : best,
          points.at(-1),
        );
  const [label, unit] = metrics[metric];
  const stroke = points.map(({ x, y, gap }) => (gap ? 'M' : 'L') + x + ',' + y).join(' ');
  const start = history[0]?.sampledAtMs;
  const end = history.at(-1)?.sampledAtMs;

  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack
        direction="row"
        flexWrap="wrap"
        alignItems="center"
        justifyContent="space-between"
        gap={2}
      >
        <Typography variant="h5">{t(replay ? '历史趋势' : '最近 15 分钟')}</Typography>
        <TextField
          select
          value={metric}
          label={t('趋势指标')}
          sx={{ width: 184, maxWidth: '100%' }}
          onChange={(event) => {
            setMetric(event.target.value as Metric);
            setCursor(undefined);
          }}
        >
          {Object.entries(metrics).map(([key, [name]]) => (
            <MenuItem key={key} value={key}>
              {t(name)}
            </MenuItem>
          ))}
        </TextField>
      </Stack>
      {focus && start && end ? (
        <>
          <Typography sx={{ mt: 1, mb: 2, fontWeight: 600 }}>
            <Box component="span" color="text.secondary" sx={{ fontWeight: 400, mr: 1.5 }}>
              {clock.format(focus.time)}
            </Box>
            {focus.value.toFixed(metric === 'slowFrames' ? 0 : 1)} {unit}
          </Typography>
          <Box
            sx={{
              position: 'relative',
              ml: 5,
              mr: 1,
              mb: 4,
              height: 156,
              color: 'primary.main',
              touchAction: 'pan-y',
            }}
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setCursor(((event.clientX - rect.left) * 100) / rect.width);
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === 'mouse') setCursor(undefined);
            }}
          >
            {[0, 1, 2].map((i) => (
              <Box
                key={i}
                sx={{
                  position: 'absolute',
                  width: '100%',
                  top: i * 50 + '%',
                  borderTop: 1,
                  borderColor: 'divider',
                }}
              >
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{
                    position: 'absolute',
                    right: 'calc(100% + 8px)',
                    transform: 'translateY(-50%)',
                  }}
                >
                  {top * (1 - i / 2)}
                </Typography>
              </Box>
            ))}
            <svg
              width="100%"
              height="100%"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              role="img"
              aria-label={t(label)}
              style={{ overflow: 'visible' }}
            >
              <path
                d={stroke}
                stroke="currentColor"
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
                strokeWidth={2.5}
              />
              <line
                x1={focus.x}
                x2={focus.x}
                y1={0}
                y2={100}
                stroke="currentColor"
                opacity=".55"
                vectorEffect="non-scaling-stroke"
                strokeDasharray="4 3"
              />
            </svg>
            {points.map(
              ({ x, y, time, gap }, i) =>
                (time === focus.time || (gap && points[i + 1]?.gap !== false)) && (
                  <Box
                    key={time + '-' + i}
                    sx={{
                      position: 'absolute',
                      left: x + '%',
                      top: y + '%',
                      width: time === focus.time ? 10 : 5,
                      aspectRatio: 1,
                      borderRadius: '50%',
                      bgcolor: 'primary.main',
                      transform: 'translate(-50%,-50%)',
                    }}
                  />
                ),
            )}
            <Box
              component="input"
              type="range"
              min={0}
              max={points.length - 1}
              value={points.indexOf(focus)}
              aria-label={t(label)}
              aria-valuetext={clock.format(focus.time) + ' ' + focus.value.toFixed(1) + ' ' + unit}
              onChange={(event) => setCursor(points[Number(event.target.value)]?.x)}
              sx={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                opacity: 0,
                m: 0,
                cursor: 'crosshair',
              }}
            />
            <Stack
              direction="row"
              justifyContent="space-between"
              color="text.secondary"
              sx={{ mt: 0.75 }}
            >
              <Typography variant="caption">{clock.format(start)}</Typography>
              {end > start && <Typography variant="caption">{clock.format(end)}</Typography>}
            </Stack>
          </Box>
        </>
      ) : (
        <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
          {t('暂无可用样本')}
        </Typography>
      )}
      <Stack gap={1} sx={{ borderTop: 1, borderColor: 'divider', pt: 2, mb: 1 }}>
        <Stack direction="row" flexWrap="wrap" columnGap={3} rowGap={1}>
          <Typography variant="body2">
            {t('累计慢帧')} · {slowFrames}
          </Typography>
          {busyPercent !== null && (
            <Typography variant="body2">
              {t('主线程占用 ≥ 90% 的时长占比')} · {busyPercent.toFixed(1)}%
            </Typography>
          )}
        </Stack>
        {worst && (
          <Stack direction="row" flexWrap="wrap" columnGap={2} rowGap={0.5} color="text.secondary">
            <Typography variant="body2" color="warning.main">
              {t('最慢帧所在采样段')} · {clock.format(worst.sampledAtMs - worst.windowMs)} –{' '}
              {clock.format(worst.sampledAtMs)}
            </Typography>
            <Typography variant="body2">
              {t('最长帧间隔')} {worst.maxMs.toFixed(1)} ms
            </Typography>
            {(['threadCpuPercent', 'processCpuPercent'] as const).map((key) =>
              worst[key] === null ? null : (
                <Typography key={key} variant="body2">
                  {t(metrics[key][0])} {worst[key].toFixed(1)}%
                </Typography>
              ),
            )}
            {worst.scopes?.saveWorld && (
              <Typography variant="body2">
                {t('存档调用')} {worst.scopes.saveWorld.totalMs.toFixed(1)} ms
              </Typography>
            )}
          </Stack>
        )}
      </Stack>
      <Typography variant="body2" color="text.secondary">
        {t('按北京时间绘制。诊断指标只显示有采样的时段。')}
      </Typography>
    </Surface>
  );
}
