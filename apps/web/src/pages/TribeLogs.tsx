import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Chip,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { ArrowLeftIcon, PlusIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { instanceTarget } from '@ark-control/common';
import type { Subscription } from '@ark-control/common';
import { useUiStore, useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';
import { request } from '@/api';
import {
  ConfirmDialog,
  Empty,
  FormDialog,
  PageHeading,
  Surface,
  formatDate,
  matches,
  useMutation,
} from '@/components';
import type { Field, FormValues } from '@/components';

export default function TribeLogs() {
  const { botId } = useParams();
  return <BotTribeLogs key={botId} botId={botId ?? ''} />;
}

function BotTribeLogs({ botId }: { botId: string }) {
  const { t } = useTranslation();
  const data = useWorkspaceStore((state) => state.data);
  const query = useWorkspaceStore((state) => state.query);
  const can = useWorkspaceCan();
  const mutate = useMutation();
  const notify = useUiStore((state) => state.notify);
  const [edit, setEdit] = useState<Subscription | 'new' | null>(null);
  const [remove, setRemove] = useState<Subscription | null>(null);
  const handleCreateClick = useCallback(() => setEdit('new'), []);
  const bot = data?.bots.find((item) => item.id === botId);
  const groups = data?.groups.filter((group) => group.botId === botId) ?? [];
  const writableMaps =
    data?.instances.filter((map) => can('subscriptions.write', instanceTarget(map))) ?? [];
  const canCreate = groups.length > 0 && writableMaps.length > 0;
  const endpoint = `/bots/${encodeURIComponent(botId)}/tribe-logs`;
  const values: FormValues =
    edit && edit !== 'new'
      ? {
          ...edit,
          expiresAt: edit.expiresAt
            ? new Date(Date.parse(edit.expiresAt) + 8 * 3600000).toISOString().slice(0, 16)
            : '',
        }
      : {
          customer: '',
          instanceId: writableMaps[0]?.id ?? '',
          tribeId: '',
          tribeName: '',
          botMode: bot?.isDefault ? 'default' : 'custom',
          groupId: '',
          enabled: true,
          expiresAt: '',
        };
  const fields: Field[] = [
    { key: 'customer', label: '客户名称', required: true },
    {
      key: 'instanceId',
      label: '地图实例',
      kind: 'select',
      required: true,
      options: writableMaps.map((item) => ({
        value: item.id,
        label: `${item.name} · ${item.mapLabel}`,
      })),
    },
    {
      key: 'tribeId',
      label: '部落 ID',
      required: true,
      helper: '以实际部落 ID 绑定，改名不会串群。可在日志中查看已采集的部落。',
    },
    { key: 'tribeName', label: '部落名称', required: true },
    {
      key: 'groupId',
      label: '目标 QQ 群',
      kind: 'select',
      required: true,
      options: groups.map((group) => ({ value: group.id, label: group.name })),
    },
    {
      key: 'expiresAt',
      label: '到期时间（北京时间，可留空）',
      helper: '格式：2026-12-31T23:59；留空表示长期有效。',
    },
    { key: 'enabled', label: '启用', kind: 'switch' },
  ];
  const save = async (current: FormValues) => {
    return mutate(() =>
      request(
        edit === 'new' ? endpoint : `${endpoint}/${(edit as Subscription).id}`,
        edit === 'new' ? 'POST' : 'PATCH',
        {
          ...current,
          botId,
          expiresAt: current.expiresAt
            ? new Date(`${current.expiresAt}:00+08:00`).toISOString()
            : null,
        },
      ),
    );
  };
  const handleToggleClick = useCallback(
    async (item: Subscription) => {
      try {
        await mutate(() =>
          request(`${endpoint}/${item.id}`, 'PATCH', { ...item, enabled: !item.enabled }),
        );
      } catch (error) {
        notify((error as Error).message, 'error');
      }
    },
    [endpoint, mutate, notify],
  );
  const items =
    data?.subscriptions.filter(
      (item) =>
        item.botId === botId &&
        matches(
          query,
          item.customer,
          item.tribeName,
          item.tribeId,
          data.instances.find((instance) => instance.id === item.instanceId)?.name,
        ),
    ) ?? [];
  const back = (
    <Button component={Link} to="/bots" startIcon={<ArrowLeftIcon size={17} />} sx={{ mb: 2 }}>
      QQ 机器人
    </Button>
  );
  if (!bot?.businesses?.includes('tribe-logs')) {
    return (
      <>
        {back}
        <Alert severity="warning">此机器人的部落日志业务尚未开通或不可访问。</Alert>
      </>
    );
  }
  return (
    <>
      {back}
      <PageHeading
        title={t('部落日志')}
        description={bot.name}
        action={
          writableMaps.length > 0 && (
            <Button
              variant="contained"
              onClick={handleCreateClick}
              startIcon={<PlusIcon size={18} />}
              disabled={!canCreate}
            >
              {t('添加订阅')}
            </Button>
          )
        }
      />
      <Alert severity="info" sx={{ mb: 3 }}>
        全部部落日志 · 同名合并 30 秒 · 单条也显示数量。格式：地图-部落名： 日志 (count)
      </Alert>
      {items.length ? (
        <Surface>
          <TableContainer>
            <Table>
              <TableHead>
                <TableRow>
                  {['客户名称', '地图与部落', '目标 QQ 群', '状态', '到期时间', '操作'].map(
                    (label) => (
                      <TableCell key={label}>{t(label)}</TableCell>
                    ),
                  )}
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>{item.customer}</TableCell>
                    <TableCell>
                      <Typography>
                        {data?.instances.find((instance) => instance.id === item.instanceId)?.name}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {item.tribeName} · {item.tribeId}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography>
                        {data?.groups.find((group) => group.id === item.groupId)?.name}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={item.enabled ? '已启用' : '已暂停'}
                        variant="outlined"
                        color={item.enabled ? 'success' : 'default'}
                      />
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {item.expiresAt ? formatDate(item.expiresAt) : '长期有效'}
                    </TableCell>
                    <TableCell>
                      {writableMaps.some((map) => map.id === item.instanceId) && (
                        <Stack direction="row">
                          <Button color="inherit" onClick={() => setEdit(item)}>
                            {t('编辑')}
                          </Button>
                          <Button color="inherit" onClick={() => void handleToggleClick(item)}>
                            {t(item.enabled ? '暂停' : '恢复')}
                          </Button>
                          <Button color="error" onClick={() => setRemove(item)}>
                            {t('删除')}
                          </Button>
                        </Stack>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Surface>
      ) : (
        <Surface>
          <Empty
            title={t('暂无订阅')}
            description={
              groups.length ? '选择地图、部落和目标群。' : '先在当前机器人上绑定目标 QQ 群。'
            }
            action={
              canCreate ? (
                <Button onClick={handleCreateClick} variant="contained">
                  {t('添加订阅')}
                </Button>
              ) : undefined
            }
          />
        </Surface>
      )}
      {!!data?.tribes.length && (
        <Box sx={{ mt: 4 }}>
          <Typography variant="h4" sx={{ mb: 2 }}>
            最近发现的部落
          </Typography>
          <Stack direction="row" gap={1.5} flexWrap="wrap">
            {data.tribes.slice(0, 20).map((tribe) => (
              <Chip
                key={tribe.id}
                label={`${data.instances.find((instance) => instance.id === tribe.instanceId)?.mapLabel} · ${tribe.name} · ${tribe.tribeId}`}
                variant="outlined"
              />
            ))}
          </Stack>
        </Box>
      )}
      {edit && (
        <FormDialog
          title={t(edit === 'new' ? '添加订阅' : '编辑订阅')}
          initial={values}
          fields={fields}
          onClose={() => setEdit(null)}
          onSubmit={save}
        />
      )}
      {remove && (
        <ConfirmDialog
          title="删除订阅"
          message={`停止「${remove.customer}」这条订阅的后续推送。原始日志仍保留。`}
          onClose={() => setRemove(null)}
          onConfirm={() => mutate(() => request(`${endpoint}/${remove.id}`, 'DELETE'))}
          destructive
        />
      )}
    </>
  );
}
