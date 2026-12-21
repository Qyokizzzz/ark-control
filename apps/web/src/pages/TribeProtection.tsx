import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  activeTribeRule,
  instanceTarget,
  playerScopes,
  playerScope,
  tribeProtectionIssue,
} from '@ark-control/common';
import type { TribeRule, TribeProtection, TribeProtectionView } from '@ark-control/common';
import { request } from '@/api';
import { ConfirmDialog, Empty, PageHeading, PageLoading, Surface } from '@/components';
import TribeRuleEditor from '@/components/TribeRuleEditor';
import { useWorkspaceStore, useUiStore } from '@/store';
import { useWorkspaceCan, useWorkspaceSelection } from '@/store/workspace-selection';

const stamp = (n: number) =>
  new Date((n + 28800) * 1000).toISOString().slice(0, 19).replace('T', ' ');
const clock = (n: number) =>
  n === 86400 ? '24:00:00' : new Date(n * 1000).toISOString().slice(11, 19);
function ProtectionPanel({ id }: { id: string }) {
  const { t } = useTranslation();
  const notify = useUiStore((s) => s.notify);
  const [config, setConfig] = useState<TribeProtectionView>();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<number>();
  const [remove, setRemove] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const endpoint = '/tribe-protection/' + encodeURIComponent(id);
  useEffect(() => {
    let live = true;
    void request<TribeProtectionView>(endpoint).then(
      (data) => {
        if (live) setConfig(data);
      },
      (e: Error) => {
        if (live) setError(e.message);
      },
    );
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [endpoint]);
  const save = useCallback(
    async (rules: TribeRule[]) => {
      if (!config || saving) return;
      setSaving(true);
      try {
        const result = await request<TribeProtection>(endpoint, 'PUT', {
          revision: config.revision,
          rules,
        });
        setConfig({ ...config, ...result });
        setEditing(undefined);
        setRemove(undefined);
        setError('');
        notify(t('规则已保存，等待地图同步。'), 'success');
      } finally {
        setSaving(false);
      }
    },
    [config, endpoint, saving, t, notify],
  );
  const handleSaveClick = useCallback(
    async (rule: TribeRule) => {
      if (config && editing !== undefined) {
        const next = [...config.rules];
        next[editing] = rule;
        await save(next);
      }
    },
    [save, config, editing],
  );
  if (!config) return error ? <Alert severity="error">{error}</Alert> : <PageLoading />;
  const { rules, tribes } = config;
  const describe = (r: TribeRule) => {
    if (!r.days) return stamp(r.start) + ' – ' + stamp(r.end);
    const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
      .filter((_, i) => r.days & (1 << i))
      .map((v) => t(v))
      .join(' ');
    return (
      days +
      ' · ' +
      (r.start === 0 && r.end === 86400
        ? t('全天')
        : clock(r.start) + ' – ' + (r.end < r.start ? t('次日') + ' ' : '') + clock(r.end))
    );
  };
  return (
    <Surface role="region" aria-label={t('保护规则')} sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack spacing={2}>
        <Chip
          color="success"
          variant="outlined"
          sx={{ alignSelf: 'flex-start' }}
          label={t('插件已加载')}
        />

        <Typography variant="body2" color="text.secondary">
          {t('计划按设备时间预览。请在游戏中输入 /tpstatus 核对 V2 插件实际加载的规则和最近攻击。')}
        </Typography>
        <Divider />

        <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
          <Box>
            <Typography variant="h6">
              {t('保护规则')} · {rules.length}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('北京时间')} {stamp(now)}
            </Typography>
          </Box>
          <Button
            variant="contained"
            disabled={saving || rules.length >= 200}
            onClick={() => setEditing(rules.length)}
          >
            {t('添加保护规则')}
          </Button>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {!rules.length && <Empty title="暂无保护规则" />}
        <Stack divider={<Divider />}>
          {rules.map((r, i) => {
            const expired = !r.days && now >= r.end;
            const active = activeTribeRule(r, now);
            const name = tribes.find((x) => x.tribeId === String(r.tribe))?.name;
            return (
              <Stack
                key={i}
                direction={{ xs: 'column', md: 'row' }}
                alignItems={{ md: 'center' }}
                gap={1}
                py={2}
              >
                <Box sx={{ flex: 1, overflowWrap: 'anywhere' }}>
                  <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
                    <Typography variant="subtitle1">
                      {r.tribe ? (name ?? t('指定部落')) + ' · ' + r.tribe : t('所有部落')}
                    </Typography>
                    <Chip
                      size="small"
                      color={active ? 'success' : 'default'}
                      label={t(
                        expired
                          ? '已过期'
                          : !r.enabled
                            ? '已暂停'
                            : active
                              ? '计划生效中'
                              : '时段外',
                      )}
                    />
                  </Stack>
                  <Typography variant="body2" color="text.secondary">
                    {t(r.days ? '周期性保护' : '一次性保护')} · {describe(r)}
                  </Typography>
                </Box>
                <Stack direction="row">
                  <Button disabled={saving} onClick={() => setEditing(i)}>
                    {t('编辑')}
                  </Button>
                  {(!expired || !r.enabled) && (
                    <Button
                      disabled={saving}
                      onClick={() =>
                        void save(
                          rules.map((v, k) => (k === i ? { ...v, enabled: !v.enabled } : v)),
                        ).catch((e: Error) => setError(e.message))
                      }
                    >
                      {t(r.enabled ? '暂停' : '启用')}
                    </Button>
                  )}
                  <Button color="error" disabled={saving} onClick={() => setRemove(i)}>
                    {t('删除')}
                  </Button>
                </Stack>
              </Stack>
            );
          })}
        </Stack>
        {editing !== undefined && (
          <TribeRuleEditor
            rule={rules[editing]}
            tribes={tribes}
            saving={saving}
            close={() => setEditing(undefined)}
            save={handleSaveClick}
          />
        )}
        {remove !== undefined && (
          <ConfirmDialog
            destructive
            title={t('删除保护规则')}
            message={t('删除后，该规则将在下次同步时停止保护。')}
            onClose={() => setRemove(undefined)}
            onConfirm={() => save(rules.filter((_, k) => k !== remove))}
          />
        )}
      </Stack>
    </Surface>
  );
}

export default function TribeProtectionPage() {
  const { t } = useTranslation();
  const active = useWorkspaceSelection((s) => s.active?.id);
  const instances = useWorkspaceStore((s) => s.data?.instances);
  const can = useWorkspaceCan();
  const hosts = useWorkspaceStore((s) => s.data?.hosts);
  const [params, setParams] = useSearchParams();
  const permitted = (instances ?? [])
    .filter((m) => can('maps.configure', instanceTarget(m)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const scopes = playerScopes(permitted);
  const scope = scopes.find((s) => s.id === params.get('scopeId')) ?? scopes[0];
  const maps = permitted.filter((m) => playerScope(m) === scope?.id);
  const map = maps.find((m) => m.id === params.get('instanceId')) ?? maps[0];
  const hostNames = new Map(hosts?.map((h) => [h.id, h.name]));
  const label = (m: (typeof permitted)[number]) =>
    [m.name, hostNames.get(m.hostId), m.gamePort].filter(Boolean).join(' · ');
  const issue = map && tribeProtectionIssue(map);

  return (
    <>
      <PageHeading
        title="部落保护"
        description="按地图保护部落建筑。多条规则重叠时，任一规则生效即可免伤。保护结束后恢复地图原有伤害规则。"
      />
      {!map || !scope ? (
        <Empty title="没有可配置的地图" />
      ) : (
        <Stack spacing={2.5}>
          <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
            <TextField
              select
              label={t('互通组 / 独立服')}
              value={scope.id}
              onChange={(event) => setParams({ scopeId: event.target.value })}
              sx={{ width: '100%', maxWidth: { sm: 360 } }}
            >
              {scopes.map((item) => (
                <MenuItem key={item.id} value={item.id}>
                  {item.name}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              label={t('地图')}
              value={map.id}
              onChange={(e) => setParams({ scopeId: scope.id, instanceId: e.target.value })}
              sx={{ width: '100%', maxWidth: 420 }}
            >
              {maps.map((m) => (
                <MenuItem key={m.id} value={m.id}>
                  {label(m)}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          {issue ? (
            <Alert severity="warning">
              <strong>
                {scope.name} · {label(map)}
              </strong>{' '}
              · {t(issue)}
            </Alert>
          ) : (
            <ProtectionPanel key={active + ':' + map.id} id={map.id} />
          )}
        </Stack>
      )}
    </>
  );
}
