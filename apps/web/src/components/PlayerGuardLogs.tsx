import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  LinearProgress,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { GuardLogEntry, GuardLogPage } from '@ark-control/common';
import { request } from '@/api';
import Empty from './Empty';
import Surface from './Surface';

const causes = {
  'c4-limit': '生物身上已有 C4',
  'loot-distance': '超出掉落包拾取距离',
  'loot-obstructed': '掉落包与玩家之间有遮挡',
  'armor-restrained': '受控状态尝试换甲',
  'armor-rate': '换甲过快',
  'building-zone': '禁建区域内放置建筑',
};
const restrained: Record<string, string> = {
  handcuffed: '手铐',
  'noglin-controlled': '诺格林控制',
  'unconscious-or-sleeping': '昏迷或睡眠',
};
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });
const coords = (point: [number, number, number]) =>
  point.map((value) => value.toFixed(1)).join('，');

function GuardRow({ row, signal, gap }: { row: GuardLogEntry; signal?: string; gap?: number }) {
  const hit = row.stream === 'ballistics' && row.kind === 'hit' ? row : null;
  const distance =
    hit && Math.hypot(...hit.position.map((value, index) => value - hit.targetPosition[index]!));
  const title =
    row.stream === 'anomalies'
      ? causes[row.reason]
      : row.kind === 'blocked'
        ? '已拦截 · 射速超限'
        : row.kind === 'hit'
          ? '命中'
          : '射击';
  return (
    <Box sx={{ px: { xs: 2, sm: 3 }, py: 1.75 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={0.5}>
        <Typography variant="subtitle2">
          {title} · {row.mapName}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {date.format(new Date(row.at))}
        </Typography>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        游戏 {row.player.gameName || '—'} · Steam {row.player.steamName || '—'} ·{' '}
        {row.player.steamId ?? '玩家身份未知'}
        {(row.qqNumber || row.qqNickname) && (
          <>
            {' '}
            · QQ {row.qqNumber || row.qqNickname}
            {row.qqNumber && row.qqNickname ? ' · ' + row.qqNickname : ''}
          </>
        )}
      </Typography>
      {row.stream === 'anomalies' ? (
        row.building ? (
          <Typography variant="body2" color="text.secondary">
            {row.building.zone} · {row.building.structure} · XYZ {coords(row.building.position)}
            {row.building.tribe &&
              ' · 部落 ' + row.building.tribe.name + '（' + row.building.tribe.id + '）'}
          </Typography>
        ) : (
          row.detail && (
            <Typography variant="body2" color="text.secondary">
              {restrained[row.detail] ?? row.detail}
            </Typography>
          )
        )
      ) : (
        <Stack spacing={0.75} sx={{ mt: 0.5 }}>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {row.weapon}
            {hit && (
              <>
                {' '}
                · {hit.target.gameName || hit.target.steamName || hit.target.steamId}
                {' · '}
                {hit.bone || '部位未知'} · {((distance ?? 0) / 100).toFixed(1)} m · 伤害{' '}
                {hit.damage.toFixed(1)}
              </>
            )}
            {gap != null && <> · 间隔 {gap} ms</>}
            {row.kind === 'blocked' && <> · 射击间隔限制 {row.minIntervalMs} ms</>}
            {row.kind === 'shot' && row.switchMs != null && <> · 换枪后 {row.switchMs} ms</>}
          </Typography>
          {signal && (
            <Chip
              size="small"
              color="warning"
              variant="outlined"
              label={signal}
              sx={{ alignSelf: 'start' }}
            />
          )}
          <Box component="details" sx={{ color: 'text.secondary', typography: 'body2' }}>
            <Box component="summary" sx={{ cursor: 'pointer' }}>
              坐标与方向
            </Box>
            <Box>
              射手 {coords(row.position)} · 朝向 {coords(row.aim)}
            </Box>
            {hit && (
              <Box>
                目标 {coords(hit.targetPosition)}
                {hit.hitPoint && ' · 命中点 ' + coords(hit.hitPoint)}
              </Box>
            )}
          </Box>
        </Stack>
      )}
    </Box>
  );
}

export default function PlayerGuardLogs({
  scopeId,
  stream,
}: {
  scopeId: string;
  stream: GuardLogEntry['stream'];
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState({ steamId: '', before: null as GuardLogPage['before'] });
  const [page, setPage] = useState<GuardLogPage | null>(null);
  const [error, setError] = useState('');
  const valid = !search.trim() || /^765\d{14}$/.test(search.trim());
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ scopeId, stream, steamId: query.steamId });
    if (query.before) {
      params.set('before', String(query.before.at));
      params.set('beforeId', query.before.id);
    }
    void request<GuardLogPage>(`/player-guard/logs?${params}`).then(
      (data) => {
        if (active) setPage(data);
      },
      (failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : '读取日志失败。');
      },
    );
    return () => {
      active = false;
    };
  }, [query, scopeId, stream]);

  const signals = new Map(page?.analysis?.signals.map(({ id, reason }) => [id, reason]));
  const gaps = useMemo(() => {
    const byEvent = new Map<string, number>();
    const previous = new Map<string, number>();
    for (const row of [...(page?.rows ?? [])].reverse()) {
      if (row.stream !== 'ballistics' || row.kind === 'blocked') continue;
      const key = JSON.stringify([
        row.instanceId,
        row.player.steamId,
        row.kind,
        row.kind === 'hit' ? row.target.steamId : null,
      ]);
      const at = Date.parse(row.at);
      const earlier = previous.get(key);
      if (earlier !== undefined) byEvent.set(row.id, at - earlier);
      previous.set(key, at);
    }
    return byEvent;
  }, [page]);
  const browse = (before: GuardLogPage['before'], steamId = query.steamId) => {
    setPage(null);
    setError('');
    setQuery({ before, steamId });
  };

  return (
    <Stack spacing={2}>
      <Stack
        component="form"
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) browse(null, search.trim());
        }}
      >
        <TextField
          size="small"
          label="SteamID"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          error={!valid}
          helperText={valid ? undefined : '请输入 17 位 SteamID'}
          slotProps={{ htmlInput: { inputMode: 'numeric', maxLength: 17 } }}
        />
        <Button
          type="submit"
          variant="outlined"
          disabled={!valid}
          sx={{ alignSelf: 'start', height: 40 }}
        >
          查询
        </Button>
      </Stack>
      {error ? (
        <Alert severity="error">{error}</Alert>
      ) : !page ? (
        <LinearProgress />
      ) : (
        <>
          {page.analysis && (
            <Stack direction="row" useFlexGap flexWrap="wrap" gap={1}>
              <Chip label={`射击 ${page.analysis.recordedShots}`} />
              <Chip label={`关联命中 ${page.analysis.confirmedHitShots}`} />
              <Chip label={`未关联命中 ${page.analysis.unpairedHits}`} />
              <Chip label={`拦截 ${page.analysis.blockedShots}`} />
            </Stack>
          )}
          <Surface>
            {page.rows.length ? (
              <Stack divider={<Divider />}>
                {page.rows.map((row) => (
                  <GuardRow
                    key={row.id}
                    row={row}
                    signal={signals.get(row.id)}
                    gap={gaps.get(row.id)}
                  />
                ))}
              </Stack>
            ) : (
              <Empty title="暂无记录" />
            )}
          </Surface>
          {(query.before || page.before) && (
            <Stack direction="row" spacing={1}>
              {query.before && <Button onClick={() => browse(null)}>返回最新</Button>}
              {page.before && <Button onClick={() => browse(page.before)}>更早记录</Button>}
            </Stack>
          )}
        </>
      )}
    </Stack>
  );
}
