import { useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import {
  createOperationId,
  instanceTarget,
  RCON_COMMAND_FEATURE,
  rconLineSchema,
} from '@ark-control/common';
import type { Command, Instance } from '@ark-control/common';
import { request } from '@/api';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';

const presets = [
  ['清理野生恐龙', 'DestroyWildDinos'],
  ['查看在线玩家', 'ListPlayers'],
  ['保存世界', 'SaveWorld'],
] as const;
type Receipt = { name: string; command?: Command; error?: string };

export default function BulkRconDialog({
  instances,
  groupName,
  onClose,
}: {
  instances: readonly Instance[];
  groupName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const can = useWorkspaceCan();
  const data = useWorkspaceStore((state) => state.data);
  const load = useWorkspaceStore((state) => state.load);
  const rows = instances
    .filter((map) => can('maps.rcon', instanceTarget(map)))
    .map((map) => {
      const host = data?.hosts.find((item) => item.id === map.hostId);
      const blocked =
        map.status !== 'running'
          ? '地图未运行'
          : host?.status !== 'online'
            ? '主机离线'
            : host.features && !host.features.includes(RCON_COMMAND_FEATURE)
              ? '请更新主机助手'
              : data?.commands.some(
                    (item) =>
                      item.instanceId === map.id &&
                      ['queued', 'leased', 'executing', 'cancelling'].includes(item.status),
                  )
                ? '任务执行中'
                : null;
      return { map, blocked };
    });
  const available = rows.filter((row) => !row.blocked).map((row) => row.map);
  const [selected, setSelected] = useState(() => available.map((map) => map.id));
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const targets = available.filter((map) => selected.includes(map.id));
  const parsed = rconLineSchema.safeParse(line);
  const send = async () => {
    if (busy || !parsed.success || !targets.length || receipts) return;
    setBusy(true);
    try {
      const result = await Promise.all(
        targets.map(async (map) => {
          try {
            const command = await request<Command>('/instances/' + map.id + '/commands', 'POST', {
              kind: 'rcon',
              message: parsed.data,
              idempotencyKey: createOperationId(),
            });
            return { name: map.name, command };
          } catch (error) {
            return {
              name: map.name,
              error: error instanceof Error ? error.message : t('提交失败'),
            };
          }
        }),
      );
      setReceipts(result);
      void load();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose}>
      <DialogTitle>
        {t('批量 RCON')} · {groupName}
      </DialogTitle>
      <DialogContent dividers>
        <Stack gap={2}>
          {!receipts ? (
            <>
              <Stack direction="row" flexWrap="wrap" gap={1}>
                {presets.map(([label, value]) => (
                  <Button
                    key={value}
                    size="small"
                    variant={line === value ? 'contained' : 'outlined'}
                    disabled={busy}
                    onClick={() => setLine(value)}
                  >
                    {t(label)}
                  </Button>
                ))}
              </Stack>
              <TextField
                label={t('RCON 命令')}
                placeholder="DestroyWildDinos"
                value={line}
                disabled={busy}
                onChange={(event) => setLine(event.target.value)}
                error={!!line && !parsed.success}
                helperText={t('每次发送一条命令，最多 500 个字符。请勿输入密码或密钥。')}
              />
              <Alert severity="warning">
                {/^destroywilddinos$/i.test(line.trim())
                  ? t('将清除所选地图全部未驯服的生物，包括正在驯服的生物。已驯服的生物会保留。')
                  : t('命令将以管理员权限执行，请核对命令和目标地图。')}
              </Alert>
              <Stack>
                <FormControlLabel
                  control={
                    <Checkbox
                      disabled={busy || !available.length}
                      checked={!!available.length && targets.length === available.length}
                      indeterminate={!!targets.length && targets.length < available.length}
                      onChange={(_, checked) =>
                        setSelected(checked ? available.map((map) => map.id) : [])
                      }
                    />
                  }
                  label={t('全选可用地图') + ' (' + targets.length + '/' + available.length + ')'}
                />
                {rows.map(({ map, blocked }) => (
                  <FormControlLabel
                    key={map.id}
                    disabled={busy || !!blocked}
                    control={
                      <Checkbox
                        checked={!blocked && selected.includes(map.id)}
                        onChange={(_, checked) =>
                          setSelected((ids) =>
                            checked ? [...ids, map.id] : ids.filter((id) => id !== map.id),
                          )
                        }
                      />
                    }
                    label={map.name + ' · ' + map.mapLabel + (blocked ? ' · ' + t(blocked) : '')}
                  />
                ))}
              </Stack>
            </>
          ) : (
            <>
              <Typography component="code" sx={{ overflowWrap: 'anywhere' }}>
                {line}
              </Typography>
              <Alert severity="info">
                {t(
                  '收到回执表示服务器已响应，请根据返回内容判断执行效果。超时后请先核实，避免重复执行。',
                )}
              </Alert>
              {receipts.map(({ command, error, name }, index) => {
                const current = data?.commands.find((item) => item.id === command?.id) ?? command;
                const failure =
                  error ||
                  current?.error ||
                  (['failed', 'cancelled'].includes(current?.status ?? '')
                    ? t('任务未完成')
                    : null);
                const done = current?.status === 'succeeded';
                return (
                  <Stack key={index} spacing={0.5}>
                    <Typography fontWeight={600}>
                      {name} · {t(failure ? '失败' : done ? '已收到回执' : '等待回执')}
                    </Typography>
                    <Typography
                      variant="body2"
                      color={failure ? 'error' : 'text.secondary'}
                      sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                    >
                      {failure ||
                        (done
                          ? String(current?.result?.reply || t('服务器未返回文本'))
                          : current?.progress)}
                    </Typography>
                  </Stack>
                );
              })}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          {t('关闭')}
        </Button>
        {receipts ? (
          <Button
            onClick={() => {
              setReceipts(null);
              setLine('');
            }}
          >
            {t('新命令')}
          </Button>
        ) : (
          <Button
            variant="contained"
            color="warning"
            disabled={busy || !targets.length || !parsed.success}
            onClick={() => void send()}
          >
            {t('确认发送到 {{total}} 张地图', { total: targets.length })}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
