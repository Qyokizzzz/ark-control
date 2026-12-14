import { useState, useEffect } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  LinearProgress,
  MenuItem,
  Pagination,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { eventTags, performanceScopes, scopeKeys, stallLevels } from '@ark-control/common';
import type {
  ApiEnvelope,
  PerformanceSample,
  StallEvent,
  StallPage,
  PerformanceReplay,
} from '@ark-control/common';
import { http } from '@/api';
import { Surface } from '@/components';
import { clock, coordinates } from './performance-metrics';
import PerformanceTrend from './PerformanceTrend';
import PerformanceDiagnostics from './PerformanceDiagnostics';

const hourMs = 3600_000;
const dateFor = (ms: number) => new Date(ms + 8 * hourMs).toISOString().slice(0, 10);
const time = (row: PerformanceSample) => row.recordedAtMs ?? row.sampledAtMs;
function useFile<T>(url: string, revision: number) {
  const [result, setResult] = useState<{
    url: string;
    revision: number;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    void http
      .get<ApiEnvelope<T>>(url, { signal: controller.signal, timeout: 15000 })
      .then((response) => {
        if (!controller.signal.aborted) setResult({ url, revision, data: response.data.data });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setResult({
            url,
            revision,
            error: error instanceof Error ? error.message : '加载失败。',
          });
      });
    return () => controller.abort();
  }, [url, revision]);
  return result?.url === url && result.revision === revision ? result : undefined;
}
function EventRow({ event, open }: { event: StallEvent; open: () => void }) {
  const { t } = useTranslation();
  const { level, peak } = event;
  const [openedAt] = useState(() => Date.now());
  const details = [
    event.threadCpuPercent != null &&
      t('游戏主线程') + ' ' + event.threadCpuPercent.toFixed(1) + '%',
    peak && peak[2] > 0 && t('单格恐龙峰值') + ' ' + peak[2] + ' (' + coordinates(peak) + ')',
    !!event.buildingPeak && t('单格建筑峰值') + ' ' + event.buildingPeak,
    !!event.wakes && t('唤醒次数') + ' ' + event.wakes,
    !!event.savedMs && t('存档调用') + ' ' + event.savedMs.toFixed(1) + ' ms',
    !!event.turretWork?.peakCalls && t('单帧开火调用峰值') + ' ' + event.turretWork.peakCalls,
    !!event.turretWork?.peakMs &&
      t('炮塔单帧峰值') + ' ' + event.turretWork.peakMs.toFixed(2) + ' ms',
    ...scopeKeys.map(
      (key) =>
        event.timing?.[key] !== undefined &&
        t(performanceScopes[key][0]) + ' ' + event.timing[key] + '%',
    ),
  ].filter(Boolean);
  return (
    <Stack sx={{ py: 2, borderTop: 1, borderColor: 'divider' }} gap={1}>
      <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1.25}>
        <Typography fontWeight={600}>
          {dateFor(event.timestamp)} {clock.format(event.timestamp)}
        </Typography>
        <Chip
          color={level === 'severe' ? 'error' : level === 'moderate' ? 'warning' : 'default'}
          size="small"
          label={t(stallLevels[level])}
        />
        <Typography variant="body2">
          {event.maxMs.toFixed(1)} ms · {t('慢帧数')} {event.slowFrames} · {event.fps.toFixed(1)}{' '}
          FPS
        </Typography>
        {openedAt - event.timestamp <= 720 * hourMs && (
          <Button size="small" sx={{ ml: 'auto' }} onClick={open}>
            {t('回放')}
          </Button>
        )}
      </Stack>
      <Stack direction="row" flexWrap="wrap" gap={0.75}>
        {event.tags.map((tag) => (
          <Chip key={tag} size="small" variant="outlined" label={t(eventTags[tag])} />
        ))}
      </Stack>
      {details.length > 0 && (
        <Typography variant="body2" color="text.secondary">
          {details.join(' · ')}
        </Typography>
      )}
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ fontVariantNumeric: 'tabular-nums' }}
      >
        <Box component="span" sx={{ userSelect: 'all', fontFamily: 'monospace' }}>
          {event.id}
        </Box>{' '}
        · PID {event.pid}
      </Typography>
    </Stack>
  );
}

function Events({ id, open }: { id: string; open: (event: StallEvent) => void }) {
  const { t } = useTranslation();
  const [params, setParams] = useState(() => ({
    day: dateFor(Date.now()),
    level: '',
    tag: '',
    q: '',
    page: 1,
  }));
  const [text, setText] = useState('');
  const [rev, reload] = useState(0);
  const { day, level, tag, q, page } = params;
  const query = new URLSearchParams({ day, page: String(page) });
  if (q) query.set('q', q);
  if (level) query.set('level', level);
  if (tag) query.set('tag', tag);
  const result = useFile<StallPage>('/performance/' + id + '/events?' + query, rev);
  const change = (patch: Partial<typeof params>) => setParams({ ...params, page: 1, ...patch });
  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack gap={2}>
        <Box
          component="form"
          onSubmit={(e) => {
            e.preventDefault();
            const search = text.trim();
            const found = /^s-(\d{4})(\d\d)(\d\d)-/i.exec(search);
            change({ q: search, day: found ? found.slice(1).join('-') : day });
            reload(rev + 1);
          }}
          sx={{
            display: 'grid',
            gridTemplateColumns: {
              xs: '1fr',
              sm: 'repeat(2,minmax(0,1fr))',
              xl: '1.1fr 1fr 1.35fr 1.6fr auto',
            },
            gap: 1.5,
          }}
        >
          <TextField
            type="date"
            value={day}
            label={t('日期（北京时间）')}
            slotProps={{ inputLabel: { shrink: true } }}
            onChange={(e) => {
              if (e.target.value) {
                change({ day: e.target.value, q: '' });
                setText('');
              }
            }}
          />
          {(
            [
              ['level', '严重程度', stallLevels],
              ['tag', '事件标签', eventTags],
            ] as const
          ).map(([key, label, options]) => (
            <TextField
              select
              key={key}
              label={t(label)}
              value={params[key] || 'all'}
              onChange={(e) => change({ [key]: e.target.value === 'all' ? '' : e.target.value })}
            >
              <MenuItem value="all">{t('全部')}</MenuItem>
              {Object.entries(options).map(([k, v]) => (
                <MenuItem key={k} value={k}>
                  {t(v)}
                </MenuItem>
              ))}
            </TextField>
          ))}
          <TextField
            value={text}
            label={t('事件编号、标签或 PID')}
            slotProps={{ htmlInput: { maxLength: 80 } }}
            onChange={(e) => setText(e.target.value)}
          />
          <Button variant="outlined" type="submit">
            {t('查询')}
          </Button>
        </Box>
        <Typography color="text.secondary" variant="body2">
          {t(
            '保留 90 天。每个慢帧采样段记一条，按最长帧间隔分级。100 / 250 / 500 ms 分别为慢帧、明显卡顿和严重卡顿。标签只表示同期观测结果。',
          )}
        </Typography>
        {!result ? (
          <LinearProgress />
        ) : result.error ? (
          <Alert severity="warning">{result.error}</Alert>
        ) : (
          result.data && (
            <>
              <Typography variant="body2">
                {t('匹配事件')} · {result.data.total}
              </Typography>
              <Box>
                {result.data.items.map((item) => (
                  <EventRow key={item.id} event={item} open={() => open(item)} />
                ))}
              </Box>
              {result.data.total > 20 && (
                <Pagination
                  count={Math.ceil(result.data.total / 20)}
                  page={page}
                  size="small"
                  siblingCount={0}
                  onChange={(_, p) => change({ page: p })}
                />
              )}
            </>
          )
        )}
      </Stack>
    </Surface>
  );
}

function Replay({ id, event }: { id: string; event?: StallEvent }) {
  const { t } = useTranslation();
  const [hour, setHour] = useState(() => Math.floor((event?.timestamp ?? Date.now()) / hourMs));
  const [rev, reload] = useState(0);
  const [focus, setFocus] = useState<number>();
  const result = useFile<PerformanceReplay>('/performance/' + id + '/history?hour=' + hour, rev);
  const rows = result?.data?.history ?? [];
  const resolution = result?.data?.resolutionSeconds ?? 5;
  const localHour = (hour + 8) % 24;
  const target =
    event &&
    rows.find(
      (row) =>
        row.pid === event.pid &&
        (resolution === 5
          ? time(row) === event.timestamp
          : Math.floor(time(row) / (resolution * 1000)) ===
            Math.floor(event.timestamp / (resolution * 1000))),
    );
  const selected = rows.find((row) => time(row) === focus) ?? target ?? rows.at(-1);
  const stamp = selected && time(selected);
  return (
    <>
      <Surface sx={{ p: { xs: 2, sm: 3 } }}>
        <Stack gap={2}>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', sm: '1.5fr 1fr auto' },
              gap: 1.5,
            }}
          >
            <TextField
              type="date"
              label={t('日期（北京时间）')}
              slotProps={{ inputLabel: { shrink: true } }}
              value={dateFor(hour * hourMs)}
              onChange={(e) => {
                const date = Date.parse(e.target.value + 'T00:00:00+08:00');
                if (Number.isFinite(date) && date > 0) setHour(date / hourMs + localHour);
              }}
            />
            <TextField
              select
              label={t('起始小时')}
              value={localHour}
              onChange={(e) => setHour(hour - localHour + Number(e.target.value))}
            >
              {Array.from({ length: 24 }, (_, i) => (
                <MenuItem value={i} key={i}>
                  {String(i).padStart(2, '0')}:00
                </MenuItem>
              ))}
            </TextField>
            <Button variant="outlined" onClick={() => reload(rev + 1)}>
              {t('刷新')}
            </Button>
          </Box>
          <Typography variant="body2" color="text.secondary">
            {t(
              '按小时回放。近 24 小时保留原始样本，7 天内按分钟、30 天内按 5 分钟汇总。汇总保留最差 P95、P99 和最慢采样段的密度快照。',
            )}
          </Typography>
          {!result ? (
            <LinearProgress />
          ) : result.error ? (
            <Alert severity="warning">{result.error}</Alert>
          ) : !selected ? (
            <Typography>{t('暂无可用样本')}</Typography>
          ) : (
            <>
              {event &&
                Math.floor(event.timestamp / hourMs) === hour &&
                (!target || target === selected) && (
                  <Alert severity={target ? 'info' : 'warning'}>
                    {event.id} ·{' '}
                    {t(target ? '已定位事件所在采样段' : '事件采样段不可用，显示本小时其他样本')}
                  </Alert>
                )}
              <TextField
                select
                label={t('查看采样段')}
                value={stamp}
                onChange={(e) => setFocus(Number(e.target.value))}
              >
                {rows.map((row) => (
                  <MenuItem value={time(row)} key={time(row) + '-' + row.pid}>
                    {clock.format(time(row))} · {row.maxMs.toFixed(1)} ms · PID {row.pid}
                  </MenuItem>
                ))}
              </TextField>
            </>
          )}
        </Stack>
      </Surface>
      {selected && (
        <>
          <PerformanceTrend
            history={rows.map((row) => ({ ...row, sampledAtMs: time(row) }))}
            replay
            focusTime={stamp}
          />
          <PerformanceDiagnostics history={[selected]} focus={selected} />
        </>
      )}
    </>
  );
}

export default function PerformanceDetails({
  id,
  live,
}: {
  id: string;
  live: PerformanceSample[];
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState(0);
  const [event, setEvent] = useState<StallEvent>();
  const current = live.at(-1);
  return (
    <>
      <Tabs
        value={tab}
        variant="fullWidth"
        onChange={(_, value: number) => {
          setTab(value);
          setEvent(undefined);
        }}
      >
        {['实时趋势', '历史回放', '卡顿日志'].map((label) => (
          <Tab key={label} sx={{ minWidth: 0, px: 0.5 }} label={t(label)} />
        ))}
      </Tabs>
      {tab === 0 && current && (
        <>
          <PerformanceTrend history={live.map((row) => ({ ...row, sampledAtMs: time(row) }))} />
          <PerformanceDiagnostics history={live} focus={current} />
        </>
      )}
      {tab === 1 && <Replay id={id} event={event} />}
      {tab === 2 && (
        <Events
          id={id}
          open={(item) => {
            setEvent(item);
            setTab(1);
          }}
        />
      )}
    </>
  );
}
