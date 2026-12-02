import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Divider,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { ArrowLeftIcon, ArrowSquareOutIcon, UploadSimpleIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  ARKSHOP_UI_WORKSHOP_ID,
  PLUGIN_ARCHIVE_LIMIT,
  createOperationId,
  defaultPluginDependencies,
  pluginBranchSchema,
  pluginIdSchema,
  pluginName,
  serverPlugins,
} from '@ark-control/common';
import type {
  ApiEnvelope,
  GameBranch,
  PluginInstallRequest,
  PluginKey,
  PluginMap,
  ServerPluginsView,
} from '@ark-control/common';
import { http, request } from '@/api';
import {
  ConfirmDialog,
  Empty,
  FormDialog,
  PageHeading,
  Status,
  Surface,
  formatDate,
} from '@/components';
import { useWorkspaceSelection } from '@/store/workspace-selection';

const branches: Record<GameBranch, string> = {
  public: '公开分支 · 361',
  preaquatica: 'preaquatica · 358',
};
const taskActive = (status: string) =>
  ['queued', 'leased', 'executing', 'cancelling'].includes(status);

function pluginStatus(map: PluginMap, id: PluginKey) {
  if (!map.report) return { label: '待检测', color: 'default' } as const;
  if (map.report.loaded?.includes(id)) return { label: 'DLL 已加载', color: 'success' } as const;
  if (!map.report.installed.includes(id)) return { label: '未安装', color: 'default' } as const;
  if (!map.running) return { label: '已安装，待启动验证', color: 'info' } as const;
  if (map.report.loaded === null) return { label: '已安装，待检测加载', color: 'info' } as const;
  return { label: '已安装，未检测到加载', color: 'warning' } as const;
}

type PackageEntry = ServerPluginsView['packages'][number];
const packageKey = ({ pluginId, branch }: Pick<PackageEntry, 'pluginId' | 'branch'>) =>
  `${branch}:${pluginId}`;

function PluginMapRow({
  map,
  plugins,
  missing,
  blocked,
  checked,
  disabled,
  names,
  onToggle,
}: {
  map: PluginMap;
  plugins: PluginKey[];
  missing: PluginKey[];
  blocked: string | null;
  checked: boolean;
  disabled: boolean;
  names: (id: PluginKey) => string;
  onToggle: (id: string, checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Box
      component="li"
      sx={{ listStyle: 'none', py: 1.75, '& + li': { borderTop: 1, borderColor: 'divider' } }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}>
        <Box sx={{ minWidth: 0 }}>
          <FormControlLabel
            sx={{
              m: 0,
              '& .MuiFormControlLabel-label': { overflowWrap: 'anywhere', fontWeight: 650 },
            }}
            control={
              <Checkbox
                size="small"
                checked={checked}
                disabled={disabled}
                onChange={(_, next) => onToggle(map.id, next)}
              />
            }
            label={map.name}
          />
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ ml: 4.5, overflowWrap: 'anywhere' }}
          >
            {map.hostName} · {t(branches[map.branch])}
          </Typography>
        </Box>
        {map.task && <Status value={map.task.status} />}
      </Stack>
      <Stack sx={{ ml: { xs: 0, sm: 4.5 }, mt: 1 }} gap={1} aria-label={t('插件状态')}>
        {plugins.length > 0 && (
          <Stack direction="row" flexWrap="wrap" gap={0.75}>
            {plugins.map((id) => {
              const { label, color } = pluginStatus(map, id);
              return (
                <Chip
                  key={id}
                  size="small"
                  variant="outlined"
                  color={color}
                  label={`${names(id)} · ${t(label)}`}
                />
              );
            })}
          </Stack>
        )}
        {missing.length > 0 && (
          <Typography variant="body2" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>
            {t('缺少前置插件：{{plugins}}', { plugins: missing.map(names).join('、') })}
          </Typography>
        )}
        {map.task && (
          <Box role="status">
            {taskActive(map.task.status) && <LinearProgress sx={{ mb: 0.5 }} />}
            <Typography
              variant="body2"
              color={map.task.error ? 'error.main' : 'text.secondary'}
              sx={{ overflowWrap: 'anywhere' }}
            >
              {map.task.error ?? map.task.progress}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {formatDate(map.task.createdAt)}
            </Typography>
          </Box>
        )}
        {blocked && (
          <Typography variant="body2" color="text.secondary">
            {t(blocked)}
          </Typography>
        )}
      </Stack>
    </Box>
  );
}

function PluginUploadDialog({
  branch,
  onClose,
  onUploaded,
}: {
  branch: GameBranch;
  onClose: () => void;
  onUploaded: (item: PackageEntry) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const invalid =
    !!file && (!file.size || file.size > PLUGIN_ARCHIVE_LIMIT || !/\.zip$/i.test(file.name));
  return (
    <FormDialog
      title="上传插件包"
      submitLabel="上传"
      submitDisabled={!file || invalid}
      initial={{ pluginId: 'custom', branch }}
      fields={[
        {
          key: 'pluginId',
          label: '插件',
          kind: 'select',
          required: true,
          options: [
            { value: 'custom', label: '自定义' },
            ...pluginIdSchema.options
              .filter((id) => id !== 'ark-control-shop')
              .map((id) => ({ value: id, label: serverPlugins[id].name })),
          ],
        },
        {
          key: 'branch',
          label: '游戏分支',
          kind: 'select',
          required: true,
          options: pluginBranchSchema.options.map((value) => ({
            value,
            label: branches[value],
          })),
        },
        { key: 'file', label: '上传 ZIP' },
      ]}
      renderField={(field, values, _change, busy) => {
        if (field.key !== 'file') return undefined;
        const preset = pluginIdSchema.safeParse(values.pluginId);
        const officialUrl = preset.success ? serverPlugins[preset.data].officialUrl : undefined;
        return (
          <Stack gap={1}>
            <Box
              sx={(theme) => ({
                display: 'grid',
                gridTemplateColumns: officialUrl ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
                gap: 1,
                '& > .MuiButton-root': {
                  // Match the line box and vertical padding of the outlined selects above.
                  height: `calc(${theme.typography.body1.fontSize} * 1.4375 + 33px)`,
                  minWidth: 0,
                },
              })}
            >
              <Button
                variant="outlined"
                color="inherit"
                size="small"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
                startIcon={<UploadSimpleIcon size={16} />}
              >
                {t('上传 ZIP')}
              </Button>
              <input
                ref={fileInput}
                type="file"
                hidden
                disabled={busy}
                accept=".zip,application/zip"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
              {officialUrl && (
                <Button
                  variant="outlined"
                  color="inherit"
                  href={officialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  size="small"
                  endIcon={<ArrowSquareOutIcon size={15} aria-hidden />}
                >
                  {t('官方下载')}
                </Button>
              )}
            </Box>
            <Typography
              variant="caption"
              color={invalid ? 'error.main' : 'text.secondary'}
              sx={{ overflowWrap: 'anywhere' }}
            >
              {invalid
                ? t('请选择不超过 64 MiB 的 ZIP。')
                : (file?.name ?? t('ZIP 安装包最多 64 MiB。'))}
            </Typography>
            {values.pluginId === 'arkshop-ui' && (
              <Typography variant="caption" color="text.secondary">
                {t('ArkShopUI 需要官方 ArkShop 3.02+，目标地图还需启用模组 {{id}}。', {
                  id: ARKSHOP_UI_WORKSHOP_ID,
                })}
              </Typography>
            )}
          </Stack>
        );
      }}
      onClose={onClose}
      onSubmit={async (values) => {
        if (!file || invalid) throw new Error(t('请选择不超过 64 MiB 的 ZIP。'));
        const preset = pluginIdSchema.safeParse(values.pluginId);
        const plugin = preset.success ? preset.data : 'custom';
        const selectedBranch = pluginBranchSchema.parse(values.branch);
        const query = new URLSearchParams({ name: file.name });
        const response = await http.post<ApiEnvelope<PackageEntry>>(
          `/server-plugins/packages/${selectedBranch}/${plugin}?${query}`,
          file,
          { headers: { 'Content-Type': 'application/octet-stream' }, timeout: 300000 },
        );
        await onUploaded(response.data.data);
      }}
    />
  );
}

function PluginInstallation({
  data,
  scope,
  refresh,
}: {
  data: ServerPluginsView;
  scope?: ServerPluginsView['scopes'][number];
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [deselected, setDeselected] = useState<string[]>([]);
  const [selectedPackage, setSelectedPackage] = useState('');
  const [showUpload, setShowUpload] = useState(false);
  const [deleting, setDeleting] = useState<PackageEntry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = useRef({ key: '', fingerprint: '' });
  const maps = data.maps.filter(({ scopeId }) => scope?.id === scopeId);
  const { packages } = data;
  const active = packages.find((item) => packageKey(item) === selectedPackage);
  const dependencies =
    active?.dependencies ?? (active ? defaultPluginDependencies(active.pluginId) : []);
  const title = (item: PackageEntry) => item.pluginName ?? t(pluginName(item.pluginId));
  const packageTitles = new Map(packages.map((item) => [packageKey(item), title(item)]));
  const nameInBranch = (pluginId: PluginKey, branch: GameBranch) =>
    packageTitles.get(packageKey({ pluginId, branch })) ?? t(pluginName(pluginId));

  const mapRows = maps.map((map) => {
    const sameBranch = active?.branch === map.branch;
    const missing =
      sameBranch && map.report
        ? dependencies.filter((id) => !map.report?.installed.includes(id))
        : [];
    let blocked = map.blocked;
    if (!blocked && active) {
      if (!sameBranch) blocked = '安装包与地图的游戏分支不同';
      else if (!map.pluginLibrarySupported) blocked = '请更新并重启主机助手';
      else if (active.pluginId === (scope?.mode === 'arkshop' ? 'ark-control-shop' : 'arkshop'))
        blocked = '请先切换互通组的商店模式';
      else if (map.report?.installed.includes(active.pluginId)) blocked = '这张地图已安装此插件';
      else if (dependencies.length && !map.report) blocked = '等待主机助手检测前置插件';
    }
    const plugins = new Set(map.report?.installed ?? []);
    if (active && sameBranch) plugins.add(active.pluginId);
    return { map, blocked, missing, plugins: [...plugins] };
  });
  const eligible = mapRows.filter(
    ({ blocked, missing }) => !!active && !blocked && !missing.length,
  );
  const selected = eligible.filter(({ map }) => !deselected.includes(map.id));
  const toggleMap = (id: string, checked: boolean) =>
    setDeselected((current) =>
      checked ? current.filter((item) => item !== id) : [...current, id],
    );

  function choose(item: PackageEntry) {
    const key = packageKey(item);
    if (key !== selectedPackage) {
      setSelectedPackage(key);
      setDeselected([]);
    }
    setError('');
    setNotice('');
  }

  async function install() {
    if (!scope || !active || !selected.length) return;
    const mapIds = selected.map(({ map }) => map.id).sort();
    const target = { branch: active.branch, pluginId: active.pluginId };
    const fingerprint = JSON.stringify([scope.id, mapIds, target, active.uploadedAt]);
    if (attempt.current.fingerprint !== fingerprint)
      attempt.current = { fingerprint, key: createOperationId() };
    const input: PluginInstallRequest = {
      scopeId: scope.id,
      mapIds,
      package: target,
      idempotencyKey: attempt.current.key,
    };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { commandIds } = await request<{ commandIds: string[] }>(
        '/server-plugins/install',
        'POST',
        input,
      );
      attempt.current = { key: '', fingerprint: '' };
      setNotice(t('已提交 {{count}} 张地图的安装任务。', { count: commandIds.length }));
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : t('无法提交安装任务。'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap={2}>
      {error && <Alert severity="error">{error}</Alert>}
      {notice && <Alert severity="success">{notice}</Alert>}
      {showUpload && (
        <PluginUploadDialog
          branch={active?.branch ?? maps[0]?.branch ?? 'public'}
          onClose={() => setShowUpload(false)}
          onUploaded={async (item) => {
            choose(item);
            setNotice(t('已上传 {{plugin}}。选择地图后可安装。', { plugin: title(item) }));
            await refresh();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title="删除插件安装包"
          message={t('确认删除后台里的「{{plugin}}」安装包？', { plugin: title(deleting) })}
          destructive
          onClose={() => setDeleting(undefined)}
          onConfirm={async () => {
            await request(
              `/server-plugins/packages/${deleting.branch}/${encodeURIComponent(deleting.pluginId)}`,
              'DELETE',
            );
            if (packageKey(deleting) === selectedPackage) setSelectedPackage('');
            setError('');
            setNotice(t('已删除插件安装包。'));
            await refresh();
          }}
        />
      )}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.2fr) minmax(0, 1fr)' },
          gridTemplateAreas: { xs: '"library" "maps"', lg: '"maps library"' },
          gap: 2,
          alignItems: 'start',
        }}
      >
        <Surface sx={{ gridArea: 'library', p: { xs: 2, sm: 3 } }}>
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            flexWrap="wrap"
            gap={1}
          >
            <Typography variant="h4">{t('服务端插件列表')}</Typography>
            {data.canUpload && (
              <Button
                variant="outlined"
                color="inherit"
                size="small"
                disabled={busy}
                onClick={() => setShowUpload(true)}
                startIcon={<UploadSimpleIcon size={16} />}
              >
                {t('上传插件包')}
              </Button>
            )}
          </Stack>
          {packages.length ? (
            <Stack component="ul" divider={<Divider component="li" />} sx={{ p: 0, mb: 0 }}>
              {packages.map((item) => {
                const key = packageKey(item);
                const isSelected = key === selectedPackage;
                return (
                  <Stack
                    component="li"
                    key={key}
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    flexWrap="wrap"
                    gap={1}
                    sx={{
                      py: 1.5,
                      px: 1,
                      borderRadius: 1.5,
                      bgcolor: isSelected ? 'action.selected' : undefined,
                    }}
                  >
                    <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      <Typography variant="body2" sx={{ fontWeight: 650 }}>
                        {title(item)}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" display="block">
                        {t(branches[item.branch])} · {item.name}
                      </Typography>
                    </Box>
                    <Stack direction="row" gap={0.5}>
                      <Button
                        size="small"
                        variant={isSelected ? 'outlined' : 'text'}
                        aria-pressed={isSelected}
                        disabled={busy || !maps.length}
                        onClick={() => choose(item)}
                      >
                        {t('安装')}
                      </Button>
                      {data.canUpload && (
                        <Button
                          size="small"
                          color="error"
                          disabled={busy}
                          onClick={() => setDeleting(item)}
                        >
                          {t('删除')}
                        </Button>
                      )}
                    </Stack>
                  </Stack>
                );
              })}
            </Stack>
          ) : (
            <Empty
              title="暂无插件安装包"
              description={data.canUpload ? '通过上传插件包添加 ASE 服务端插件。' : undefined}
            />
          )}
        </Surface>
        <Surface sx={{ gridArea: 'maps', p: { xs: 2, sm: 3 } }}>
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            flexWrap="wrap"
            gap={1}
          >
            <Typography variant="h4">{t('目标地图')}</Typography>
            {maps.length > 0 && (
              <FormControlLabel
                sx={{ m: 0 }}
                control={
                  <Checkbox
                    size="small"
                    checked={!!eligible.length && selected.length === eligible.length}
                    indeterminate={selected.length > 0 && selected.length < eligible.length}
                    disabled={busy || !eligible.length}
                    onChange={(_, checked) =>
                      setDeselected(checked ? [] : eligible.map(({ map }) => map.id))
                    }
                  />
                }
                label={t('全选可安装地图')}
              />
            )}
          </Stack>
          {active && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {t('安装插件「{{plugin}}」', { plugin: title(active) })} ·{' '}
              {t(branches[active.branch])}
            </Typography>
          )}
          {maps.length ? (
            <>
              {!active && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {t('从服务端插件列表选择要安装的插件。')}
                </Typography>
              )}
              <Box component="ul" sx={{ p: 0, mt: 0, mb: 2 }}>
                {mapRows.map(({ map, plugins, missing, blocked }) => (
                  <PluginMapRow
                    key={map.id}
                    map={map}
                    plugins={plugins}
                    missing={missing}
                    blocked={blocked}
                    checked={selected.some((item) => item.map.id === map.id)}
                    disabled={!active || busy || !!blocked || !!missing.length}
                    names={(id) => nameInBranch(id, map.branch)}
                    onToggle={toggleMap}
                  />
                ))}
              </Box>
              <Button
                variant="contained"
                fullWidth
                disabled={busy || !selected.length}
                onClick={() => void install()}
              >
                {t('为 {{count}} 张地图安装', { count: selected.length })}
              </Button>
            </>
          ) : (
            <Empty
              title="暂无可查看的地图"
              description="添加地图或获取相应权限后可选择安装目标。"
            />
          )}
        </Surface>
      </Box>
    </Stack>
  );
}

function PluginWorkspace({ scopeId }: { scopeId?: string }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<ServerPluginsView | null>(null);
  const [error, setError] = useState('');
  const requestNumber = useRef(0);
  const refresh = useCallback(async () => {
    const number = ++requestNumber.current;
    try {
      const next = await request<ServerPluginsView>('/server-plugins');
      if (number !== requestNumber.current) return;
      setData(next);
      setError('');
    } catch (error) {
      if (number === requestNumber.current)
        setError(error instanceof Error ? error.message : '无法读取插件状态。');
    }
  }, []);
  useEffect(() => {
    const initial = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [refresh]);
  const chosen = scopeId ?? params.get('scopeId');
  const scope =
    data?.scopes.find((item) => item.id === chosen) ?? (scopeId ? undefined : data?.scopes[0]);
  return (
    <>
      {!scopeId && (
        <PageHeading
          title="服务端插件"
          description="为 Windows ASE 地图安装插件，查看每张地图的安装和加载状态。"
          action={
            <Button
              component={Link}
              to="/instances"
              variant="outlined"
              color="inherit"
              startIcon={<ArrowLeftIcon size={18} />}
            >
              {t('返回地图管理')}
            </Button>
          }
        />
      )}
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      {!data && !error && <LinearProgress />}
      {data && (
        <Stack gap={2}>
          {!scopeId && scope && (
            <TextField
              select
              label={t('互通组 / 独立服')}
              value={scope.id}
              onChange={(event) => setParams({ scopeId: event.target.value })}
              sx={{ width: { xs: '100%', sm: 360 } }}
            >
              {data.scopes.map(({ id, name }) => (
                <MenuItem key={id} value={id}>
                  {name}
                </MenuItem>
              ))}
            </TextField>
          )}
          <PluginInstallation
            key={`${scope?.id ?? ''}:${scope?.mode ?? ''}`}
            data={data}
            scope={scope}
            refresh={refresh}
          />
        </Stack>
      )}
    </>
  );
}

export function ClusterPlugins({ clusterId }: { clusterId: string }) {
  return <PluginWorkspace key={clusterId} scopeId={`cluster:${clusterId}`} />;
}

export default function ServerPlugins() {
  const revision = useWorkspaceSelection((state) => state.revision);
  return <PluginWorkspace key={revision} />;
}
