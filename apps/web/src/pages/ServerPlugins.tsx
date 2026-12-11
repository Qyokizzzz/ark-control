import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Collapse,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  CaretDownIcon,
  UploadSimpleIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  ARKSHOP_UI_WORKSHOP_ID,
  PLUGIN_ARCHIVE_LIMIT,
  PLUGIN_REPORT_LIMIT,
  createOperationId,
  defaultPluginDependencies,
  orderPluginPackages,
  pluginDependents,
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
import { PluginBatchUninstallDialog, PluginUninstallDialog } from './ServerPluginUninstall';

const branches: Record<GameBranch, string> = {
  public: '公开分支 · 361',
  preaquatica: 'preaquatica · 358',
};
const taskActive = (status: string) =>
  ['queued', 'leased', 'executing', 'cancelling'].includes(status);
const selectionBar = {
  mt: 2,
  py: 0.5,
  borderTop: 1,
  borderBottom: 1,
  borderColor: 'divider',
};

function pluginStatus(map: PluginMap, id: PluginKey) {
  if (!map.report) return { label: '待检测', color: 'default' } as const;
  if (!map.report.installed.includes(id)) return { label: '未安装', color: 'default' } as const;
  if (id === 'improved-commands' && map.improvedCommandsError)
    return { label: '已安装，初始化失败', color: 'error' } as const;
  if (!map.running) return { label: '已安装，待启动验证', color: 'info' } as const;
  if (map.report.loaded?.includes(id)) return { label: 'DLL 已加载', color: 'success' } as const;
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
  onUninstall,
  uninstallDisabled,
}: {
  map: PluginMap;
  plugins: PluginKey[];
  missing: PluginKey[];
  blocked: string | null;
  checked: boolean;
  disabled: boolean;
  names: (id: PluginKey) => string;
  onToggle: (id: string, checked: boolean) => void;
  onUninstall: () => void;
  uninstallDisabled: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const statuses = plugins.map((id) => ({ id, ...pluginStatus(map, id) }));
  const warnings = statuses.filter(({ color }) => color === 'warning' || color === 'error');
  const installedCount = map.report?.installed.length ?? 0;
  const loadedCount = map.running ? (map.report?.loaded?.length ?? 0) : 0;
  const task = map.task;
  const completed = task?.status === 'succeeded';
  const taskDetails = task && (
    <Box role={completed ? undefined : 'status'}>
      {taskActive(task.status) && <LinearProgress sx={{ mb: 0.5 }} />}
      <Typography
        variant="body2"
        color={task.error ? 'error.main' : 'text.secondary'}
        sx={{ overflowWrap: 'anywhere' }}
      >
        {task.error ?? task.progress}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {formatDate(task.createdAt)}
      </Typography>
    </Box>
  );
  const statusChips = (items: typeof statuses) => (
    <Stack direction="row" flexWrap="wrap" gap={0.75}>
      {items.map(({ id, label, color }) => (
        <Chip
          key={id}
          size="small"
          variant="outlined"
          color={color}
          label={`${names(id)} · ${t(label)}`}
          sx={{ maxWidth: '100%' }}
        />
      ))}
    </Stack>
  );
  return (
    <Box
      component="li"
      sx={{ listStyle: 'none', py: 1.75, '& + li': { borderTop: 1, borderColor: 'divider' } }}
    >
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="flex-start"
        gap={0.5}
        flexWrap="wrap"
      >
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
        <Stack
          direction="row"
          gap={0.75}
          alignItems="center"
          flexWrap="wrap"
          sx={{ minHeight: 34, ml: 'auto' }}
        >
          {map.running && <Status value="running" />}
          {task && !completed && <Status value={task.status} />}
          {installedCount > 0 && (
            <Button size="small" color="error" disabled={uninstallDisabled} onClick={onUninstall}>
              {t('卸载插件')}
            </Button>
          )}
        </Stack>
      </Stack>
      <Stack sx={{ ml: 4.5, mt: 0.5 }} gap={0.75} aria-label={t('插件状态')}>
        <Stack direction="row" alignItems="center" flexWrap="wrap" columnGap={1}>
          {map.report && (
            <Typography variant="body2" color="text.secondary">
              {loadedCount > 0 && t('已加载 {{count}} 个插件', { count: loadedCount })}
              {loadedCount > 0 && loadedCount !== installedCount && ' · '}
              {loadedCount !== installedCount || loadedCount === 0
                ? t('已安装 {{count}} 个插件', { count: installedCount })
                : null}
            </Typography>
          )}
          {(statuses.length > 0 || completed) && (
            <Button
              size="small"
              color="inherit"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded((current) => !current)}
              endIcon={
                <Box
                  component="span"
                  sx={{ display: 'flex', transform: expanded ? 'rotate(180deg)' : undefined }}
                >
                  <CaretDownIcon size={14} />
                </Box>
              }
            >
              {t(expanded ? '收起详情' : '展开详情')}
            </Button>
          )}
        </Stack>
        {!expanded && warnings.length > 0 && statusChips(warnings)}
        <Collapse id={detailsId} in={expanded} unmountOnExit>
          <Stack gap={1}>
            {statuses.length > 0 && statusChips(statuses)}
            {completed && taskDetails}
          </Stack>
        </Collapse>
        {missing.length > 0 && (
          <Typography variant="body2" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>
            {t('缺少前置插件：{{plugins}}', { plugins: missing.map(names).join('、') })}
          </Typography>
        )}
        {!completed && taskDetails}
        {(map.startupError || map.improvedCommandsError) && (
          <Alert
            severity="error"
            action={
              <Button component={Link} to={'/instances/' + map.id} color="inherit" size="small">
                {t('查看启动日志')}
              </Button>
            }
          >
            {map.startupError ?? map.improvedCommandsError}
          </Alert>
        )}
        {!!map.report?.installed.length && !map.pluginManagementSupported && !map.blocked && (
          <Typography variant="body2" color="text.secondary">
            {t('更新主机助手后可卸载插件。')}
          </Typography>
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
  const [selectedPackages, setSelectedPackages] = useState<string[]>([]);
  const [showUpload, setShowUpload] = useState(false);
  const [deleting, setDeleting] = useState<PackageEntry>();
  const [uninstalling, setUninstalling] = useState<string>();
  const [batchDialog, setBatchDialog] = useState<{ id?: string }>();
  const [params, setParams] = useSearchParams();
  const lastBatch = params.get('uninstallBatch');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = useRef({ key: '', fingerprint: '' });
  const maps = data.maps.filter(({ scopeId }) => scope?.id === scopeId);
  const { packages } = data;
  const oppositeShop = scope?.mode === 'independent' ? 'arkshop' : 'ark-control-shop';
  const selectable = new Set<string>();
  for (const branch of new Set(maps.map((map) => map.branch))) {
    const matching = packages.filter((item) => item.branch === branch);
    const incompatible = new Set<PluginKey>([
      oppositeShop,
      ...pluginDependents(
        oppositeShop,
        matching.map(({ pluginId }) => pluginId),
        Object.fromEntries(
          matching.map(({ pluginId, dependencies }) => [
            pluginId,
            dependencies ?? defaultPluginDependencies(pluginId),
          ]),
        ),
      ),
    ]);
    for (const item of matching)
      if (!incompatible.has(item.pluginId)) selectable.add(packageKey(item));
  }
  const active = packages.filter(
    (item) => selectable.has(packageKey(item)) && selectedPackages.includes(packageKey(item)),
  );
  const title = (item: PackageEntry) => item.pluginName ?? t(pluginName(item.pluginId));
  const packageTitles = new Map(packages.map((item) => [packageKey(item), title(item)]));
  const nameInBranch = (pluginId: PluginKey, branch: GameBranch) =>
    packageTitles.get(packageKey({ pluginId, branch })) ?? t(pluginName(pluginId));

  const mapRows = maps.map((map) => {
    const matching = active.filter((item) => item.branch === map.branch);
    const installed = map.report?.installed ?? [];
    const needed = matching.filter(({ pluginId }) => !installed.includes(pluginId));
    const { missing, circular } = orderPluginPackages(needed, installed);
    let blocked = map.blocked;
    if (!blocked && active.length) {
      if (!matching.length) blocked = '安装包与地图的游戏分支不同';
      else if (!needed.length) blocked = '这张地图已安装所选插件';
      else if (!map.pluginLibrarySupported || (needed.length > 1 && !map.pluginManagementSupported))
        blocked = '请更新并重启主机助手';
      else if (circular) blocked = '选中的安装包存在循环依赖。';
      else if (missing.length && !map.report) blocked = '等待主机助手检测前置插件';
    }
    const plugins = new Set([...installed, ...matching.map(({ pluginId }) => pluginId)]);
    const installedMissing = installed.flatMap((id) =>
      (map.report?.dependencies?.[id] ?? defaultPluginDependencies(id)).filter(
        (dependency) => !installed.includes(dependency),
      ),
    );
    return { map, blocked, missing, plugins: [...plugins], installedMissing };
  });
  const eligible = mapRows.filter(
    ({ blocked, missing }) => active.length > 0 && !blocked && !missing.length,
  );
  const selected = eligible.filter(({ map }) => !deselected.includes(map.id));
  const selectedBranches = new Set(selected.map(({ map }) => map.branch));
  const installPackages = active.filter(({ branch }) => selectedBranches.has(branch));
  const tooManyPackages = installPackages.length > PLUGIN_REPORT_LIMIT;
  const toggleMap = (id: string, checked: boolean) =>
    setDeselected((current) =>
      checked ? current.filter((item) => item !== id) : [...current, id],
    );
  const uninstallMap = maps.find((map) => map.id === uninstalling);

  function choose(keys: string[], checked: boolean) {
    setSelectedPackages((current) =>
      checked
        ? [...new Set([...current, ...keys])]
        : current.filter((value) => !keys.includes(value)),
    );
    setError('');
    setNotice('');
  }

  async function install() {
    if (!scope || !installPackages.length || tooManyPackages) return;
    const mapIds = selected.map(({ map }) => map.id).sort();
    const targets = installPackages.map(({ branch, pluginId }) => ({ branch, pluginId }));
    const fingerprint = JSON.stringify([
      scope.id,
      mapIds,
      installPackages.map((item) => [packageKey(item), item.uploadedAt]),
    ]);
    if (attempt.current.fingerprint !== fingerprint)
      attempt.current = { fingerprint, key: createOperationId() };
    const input: PluginInstallRequest = {
      scopeId: scope.id,
      mapIds,
      ...(targets.length === 1 ? { package: targets[0]! } : { packages: targets }),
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
          branch={active[0]?.branch ?? maps[0]?.branch ?? 'public'}
          onClose={() => setShowUpload(false)}
          onUploaded={async (item) => {
            choose([packageKey(item)], true);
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
            choose([packageKey(deleting)], false);
            setError('');
            setNotice(t('已删除插件安装包。'));
            await refresh();
          }}
        />
      )}
      {batchDialog && (
        <PluginBatchUninstallDialog
          maps={data.maps}
          scope={scope}
          initialId={batchDialog.id}
          name={nameInBranch}
          onClose={() => setBatchDialog(undefined)}
          onSubmitted={async (id) => {
            setParams(
              (current) => {
                const next = new URLSearchParams(current);
                next.set('uninstallBatch', id);
                return next;
              },
              { replace: true },
            );
            await refresh();
          }}
        />
      )}
      {uninstallMap && (
        <PluginUninstallDialog
          key={uninstallMap.id}
          map={uninstallMap}
          name={(id) => nameInBranch(id, uninstallMap.branch)}
          onClose={() => setUninstalling(undefined)}
          onSubmitted={async () => {
            setError('');
            setNotice(t('已提交「{{map}}」的插件卸载任务。', { map: uninstallMap.name }));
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
            sx={{ minHeight: 36 }}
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
            <>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                flexWrap="wrap"
                columnGap={1}
                sx={selectionBar}
              >
                <FormControlLabel
                  sx={{ m: 0 }}
                  control={
                    <Checkbox
                      size="small"
                      checked={selectable.size > 0 && active.length === selectable.size}
                      indeterminate={active.length > 0 && active.length < selectable.size}
                      disabled={busy || !selectable.size}
                      onChange={(_, checked) => choose([...selectable], checked)}
                    />
                  }
                  label={t('全选可用插件')}
                />
                <Typography variant="body2" color="text.secondary">
                  {t('已选 {{count}} 个安装包', { count: active.length })}
                </Typography>
              </Stack>
              <Stack component="ul" sx={{ p: 0, m: 0, listStyle: 'none' }}>
                {packages.map((item) => {
                  const key = packageKey(item);
                  const canSelect = selectable.has(key);
                  const isSelected = canSelect && selectedPackages.includes(key);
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
                        bgcolor: isSelected ? 'action.selected' : undefined,
                        '& + li': { borderTop: 1, borderColor: 'divider' },
                      }}
                    >
                      <FormControlLabel
                        sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere', flex: 1 }}
                        control={
                          <Checkbox
                            size="small"
                            checked={isSelected}
                            disabled={busy || !canSelect}
                            onChange={(_, checked) => choose([key], checked)}
                          />
                        }
                        label={
                          <Box>
                            <Typography variant="body2" fontWeight={650}>
                              {title(item)}
                            </Typography>
                            <Typography variant="caption" color="text.secondary" display="block">
                              {t(branches[item.branch])} · {item.name}
                            </Typography>
                          </Box>
                        }
                      />
                      {data.canUpload && (
                        <Button
                          size="small"
                          color="error"
                          disabled={busy}
                          onClick={() => setDeleting(item)}
                        >
                          {t('删除安装包')}
                        </Button>
                      )}
                    </Stack>
                  );
                })}
              </Stack>
            </>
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
            sx={{ minHeight: 36 }}
          >
            <Typography variant="h4">{t('目标地图')}</Typography>
            <Stack direction="row" gap={1} flexWrap="wrap">
              {lastBatch && (
                <Button size="small" onClick={() => setBatchDialog({ id: lastBatch })}>
                  {t('卸载结果')}
                </Button>
              )}
              {data.maps.some((map) => !!map.uninstall?.installed?.length) && (
                <Button
                  size="small"
                  color="error"
                  disabled={busy}
                  onClick={() => setBatchDialog({})}
                >
                  {t('批量卸载')}
                </Button>
              )}
            </Stack>
          </Stack>
          {maps.length ? (
            <>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                flexWrap="wrap"
                columnGap={1}
                sx={selectionBar}
              >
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
                <Typography variant="body2" color="text.secondary">
                  {t('已选 {{count}} 张地图', { count: selected.length })}
                </Typography>
              </Stack>
              <Box component="ul" sx={{ p: 0, m: 0 }}>
                {mapRows.map(({ map, plugins, missing, installedMissing, blocked }) => (
                  <PluginMapRow
                    key={map.id}
                    map={map}
                    plugins={plugins}
                    missing={[...new Set([...missing, ...installedMissing])]}
                    blocked={blocked}
                    checked={selected.some((item) => item.map.id === map.id)}
                    disabled={!active.length || busy || !!blocked || !!missing.length}
                    names={(id) => nameInBranch(id, map.branch)}
                    onToggle={toggleMap}
                    uninstallDisabled={busy || !!map.blocked || !map.pluginManagementSupported}
                    onUninstall={() => setUninstalling(map.id)}
                  />
                ))}
              </Box>
            </>
          ) : (
            <Empty
              title="暂无可查看的地图"
              description="添加地图或获取相应权限后可选择安装目标。"
            />
          )}
        </Surface>
      </Box>
      {maps.length > 0 && (
        <Surface sx={{ p: { xs: 2, sm: 3 } }}>
          <Stack gap={1.5}>
            {tooManyPackages && (
              <Alert severity="warning">
                {t('单次最多安装 {{count}} 个插件包，请减少勾选。', {
                  count: PLUGIN_REPORT_LIMIT,
                })}
              </Alert>
            )}
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              alignItems={{ sm: 'center' }}
              justifyContent="space-between"
              gap={1}
            >
              <Typography variant="body2" color="text.secondary" role="status">
                {t('本次安装 {{packages}} 个安装包 · {{maps}} 张地图', {
                  packages: installPackages.length,
                  maps: selected.length,
                })}
              </Typography>
              <Button
                variant="contained"
                disabled={busy || !installPackages.length || tooManyPackages}
                onClick={() => void install()}
              >
                {t('安装所选插件')}
              </Button>
            </Stack>
          </Stack>
        </Surface>
      )}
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
          description="为 Windows ASE 地图安装或卸载插件，并查看每张地图的加载状态。"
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
