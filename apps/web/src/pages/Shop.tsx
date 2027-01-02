import { useCallback, useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Menu,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  ArrowClockwiseIcon,
  DotsThreeIcon,
  FileCodeIcon,
  UploadSimpleIcon,
} from '@phosphor-icons/react';
import {
  arkShopUiKeys,
  publicShopConfig,
  shopCounts,
  validateShopConfig,
} from '@ark-control/common';
import type {
  ArkShopUiKey,
  Json,
  ShopFileCommand,
  ShopFileVersion,
  ShopLibraryView,
} from '@ark-control/common';
import { request } from '@/api';
import { PageHeading, Surface } from '@/components';
import { useWorkspaceSelection } from '@/store/workspace-selection';

const endpoint = '/management/shop/files';
type Entry = ShopLibraryView['files'][number];
type Group = ShopLibraryView['scopes'][number];
const errorText = (e: unknown) => (e instanceof Error ? e.message : '请求失败，请重试。');
let sequence = 0;
const useLibrary = create<{
  workspace?: string;
  data?: ShopLibraryView;
  loading: boolean;
  error: string;
  load: (id: string) => Promise<void>;
}>((set, get) => ({
  loading: false,
  error: '',
  async load(id) {
    const token = ++sequence;
    set({
      workspace: id,
      data: get().workspace === id ? get().data : undefined,
      loading: true,
      error: '',
    });
    try {
      const data = await request<ShopLibraryView>(endpoint);
      if (token === sequence) set({ data, loading: false });
    } catch (e) {
      if (token === sequence) set({ error: errorText(e), loading: false });
    }
  },
}));
type Edit =
  | { action: 'create' }
  | { action: 'replace' | 'bind' | 'rename' | 'delete' | 'history'; file: Entry }
  | { action: 'key'; scope: Group }
  | { action: 'restore'; file: Entry; version: ShopFileVersion };
const titles = {
  create: '上传 JSON',
  replace: '更新 JSON',
  bind: '绑定互通组',
  rename: '重命名',
  delete: '删除配置',
  history: '历史版本',
  key: '修改商城快捷键',
  restore: '回退版本',
};
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const summary = (v: ReturnType<typeof shopCounts>) =>
  v.items + ' 个商品 · ' + v.kits + ' 个礼包 · ' + v.sell + ' 个回收条目';
async function download(version: ShopFileVersion) {
  const config = await request(endpoint + '/' + version.id);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = version.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Editor({
  edit,
  data,
  onClose,
  onSaved,
  onEdit,
}: {
  edit: Edit;
  data: ShopLibraryView;
  onClose: () => void;
  onSaved: () => void;
  onEdit: (edit: Edit) => void;
}) {
  const file = 'file' in edit ? edit.file : null;
  const bound = data.scopes.filter((s) => file && s.fileId === file.id);
  const [groups, setGroups] = useState(bound);
  const [name, setName] = useState(file?.name ?? '');
  const [key, setKey] = useState<ArkShopUiKey>(edit.action === 'key' ? edit.scope.key : 'F3');
  const [upload, setUpload] = useState<{ filename: string; config: Record<string, Json> }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const uploading = edit.action === 'create' || edit.action === 'replace';
  const binding = edit.action === 'create' || edit.action === 'bind';
  const replaced = groups.filter((g) => g.fileId && g.fileId !== file?.id);
  const removed = bound.filter((s) => !groups.some((g) => g.id === s.id));
  const handleFile = useCallback(async (f: File) => {
    setBusy(true);
    setUpload(undefined);
    setError('');
    try {
      const parsed: unknown = JSON.parse((await f.text()).replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('请选择商城 JSON 对象。');
      const config = publicShopConfig(parsed as Record<string, Json>);
      if (!['ShopItems', 'Kits', 'SellItems'].some((k) => Object.hasOwn(config, k)))
        throw new Error('缺少商城条目分区。');
      const errors = validateShopConfig(config);
      if (errors.length) throw new Error(errors.join('\n'));
      setUpload({ filename: f.name, config });
      setName((old) => old || f.name.replace(/\.json$/i, '').slice(0, 80));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);
  const handleSave = async () => {
    let command: ShopFileCommand;
    const scopes = groups.map((g) => g.id);
    switch (edit.action) {
      case 'create':
        if (!upload) return;
        command = { action: 'create', name, scopes, ...upload };
        break;
      case 'replace':
        if (!upload) return;
        command = { action: 'replace', id: edit.file.id, ...upload };
        break;
      case 'rename':
        command = { action: 'rename', id: edit.file.id, name };
        break;
      case 'delete':
        command = { action: 'delete', id: edit.file.id };
        break;
      case 'bind':
        command = { action: 'bind', id: edit.file.id, scopes };
        break;
      case 'restore':
        command = { action: 'restore', id: edit.file.id, version: edit.version.id };
        break;
      case 'key':
        command = { action: 'key', scope: edit.scope.id, key };
        break;
      default:
        return;
    }
    setBusy(true);
    setError('');
    try {
      await request(endpoint, 'POST', { revision: data.revision, command });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose}>
      <DialogTitle>
        {titles[edit.action]}
        {file ? ' · ' + file.name : ''}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          {error && (
            <Alert severity="error" sx={{ whiteSpace: 'pre-line' }}>
              {error}
            </Alert>
          )}
          {(edit.action === 'create' || edit.action === 'rename') && (
            <TextField
              required
              label="配置名称"
              value={name}
              onChange={(e) => setName(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 80 } }}
            />
          )}
          {uploading && (
            <>
              <Button
                component="label"
                variant="outlined"
                disabled={busy}
                sx={{ py: 4, borderStyle: 'dashed' }}
                startIcon={<UploadSimpleIcon />}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files[0];
                  if (f && !busy) void handleFile(f);
                }}
              >
                {upload?.filename ?? '选择或拖入 JSON 文件'}
                <input
                  hidden
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFile(f);
                    e.target.value = '';
                  }}
                />
              </Button>
              {upload && (
                <Alert severity="success">校验通过 · {summary(shopCounts(upload.config))}</Alert>
              )}
            </>
          )}
          {binding && (
            <Autocomplete
              multiple
              disableCloseOnSelect
              options={data.scopes.filter((s) => s.editable)}
              value={groups}
              onChange={(_, v) => setGroups(v)}
              getOptionLabel={(s) => s.name}
              getOptionKey={(s) => s.id}
              renderOption={(props, s) => {
                const { key, ...rest } = props;
                return (
                  <li key={key} {...rest}>
                    {s.name} · {s.maps} 张地图 ·{' '}
                    {data.files.find((f) => f.id === s.fileId)?.name ?? '未绑定'}
                  </li>
                );
              }}
              renderInput={(params) => (
                <TextField {...params} label="绑定互通组" helperText="可多选，留空仅保存配置。" />
              )}
            />
          )}
          {binding && replaced.length > 0 && (
            <Alert severity="warning">
              将替换以下组当前使用的配置：{replaced.map((s) => s.name).join('、')}
            </Alert>
          )}
          {binding && removed.length > 0 && (
            <Alert severity="warning">
              解除绑定会向以下组发布空商城：{removed.map((s) => s.name).join('、')}
            </Alert>
          )}
          {edit.action === 'key' && (
            <TextField
              select
              label={edit.scope.name + ' · 商城快捷键'}
              value={key}
              onChange={(e) => setKey(e.target.value as ArkShopUiKey)}
              helperText="仅对当前互通组生效，默认 F3。"
            >
              {arkShopUiKeys.map((k) => (
                <MenuItem key={k} value={k}>
                  {k}
                </MenuItem>
              ))}
            </TextField>
          )}
          {edit.action === 'delete' && (
            <Alert severity="warning">将永久删除此配置及其全部文件版本。</Alert>
          )}
          {edit.action === 'restore' && (
            <Typography>
              将 {date(edit.version.updatedAt)} 的 {edit.version.filename}{' '}
              恢复为新版本，保留当前版本。
            </Typography>
          )}
          {(edit.action === 'replace' || edit.action === 'restore') && bound.length > 0 && (
            <Alert severity="warning">
              保存后自动下发至 {bound.map((s) => s.name).join('、')}，各组快捷键不变。
            </Alert>
          )}
          {edit.action === 'history' &&
            edit.file.versions.map((v, i) => (
              <Stack key={v.id} direction="row" alignItems="center" spacing={1}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ overflowWrap: 'anywhere' }}>
                    {i === 0 ? '当前 · ' : ''}
                    {v.filename}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {date(v.updatedAt)} · {summary(v)}
                  </Typography>
                </Box>
                <Button onClick={() => void download(v).catch((e) => setError(errorText(e)))}>
                  下载
                </Button>
                {i > 0 && edit.file.editable && (
                  <Button
                    onClick={() => onEdit({ action: 'restore', file: edit.file, version: v })}
                  >
                    回退
                  </Button>
                )}
              </Stack>
            ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          {edit.action === 'history' ? '关闭' : '取消'}
        </Button>
        {edit.action !== 'history' && (
          <Button
            variant="contained"
            color={edit.action === 'delete' ? 'error' : 'primary'}
            disabled={
              busy ||
              (uploading && !upload) ||
              (['create', 'rename'].includes(edit.action) && !name.trim())
            }
            onClick={handleSave}
          >
            {edit.action === 'delete'
              ? '确认删除'
              : edit.action === 'restore'
                ? '确认回退'
                : '保存'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

export default function Shop() {
  const active = useWorkspaceSelection((s) => s.active);
  return active ? (
    <Library key={active.id} workspace={active.id} owner={active.role === 'owner'} />
  ) : null;
}
function Library({ workspace, owner }: { workspace: string; owner: boolean }) {
  const store = useLibrary();
  const data = store.workspace === workspace ? store.data : undefined;
  const { load } = store;
  const refresh = useCallback(() => void load(workspace), [load, workspace]);
  useEffect(refresh, [refresh]);
  const [query, setQuery] = useState(''),
    [group, setGroup] = useState(''),
    [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [edit, setEdit] = useState<Edit>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [menu, setMenu] = useState<{ element: HTMLElement; file: Entry }>();
  const filtered = useMemo(
    () =>
      data?.files
        .map((file) => ({
          file,
          groups: data.scopes.filter((s) => s.fileId === file.id),
          latest: file.versions[0]!,
        }))
        .filter(
          ({ file, groups, latest }) =>
            (!group || groups.some((g) => g.id === group)) &&
            (!status || (status === 'bound') === groups.length > 0) &&
            (file.name + ' ' + latest.filename).toLowerCase().includes(query.trim().toLowerCase()),
        )
        .sort((a, b) => b.latest.updatedAt.localeCompare(a.latest.updatedAt)) ?? [],
    [data, query, group, status],
  );
  const current = Math.min(page, Math.max(0, Math.ceil(filtered.length / 10) - 1));
  const handleEdit = useCallback((v: Edit) => {
    setMenu(undefined);
    setMessage('');
    setError('');
    setEdit(v);
  }, []);
  const handleSaved = () => {
    setEdit(undefined);
    setMessage('已保存更改。');
    refresh();
  };
  const canCreate = owner || data?.scopes.some((g) => g.editable);
  return (
    <>
      <PageHeading
        title="商店管理"
        description="按 JSON 文件管理商城。点击已绑定的互通组可修改快捷键。"
        action={
          <Stack direction="row" spacing={1}>
            <Tooltip title="刷新">
              <span>
                <IconButton onClick={refresh} disabled={store.loading} aria-label="刷新">
                  <ArrowClockwiseIcon />
                </IconButton>
              </span>
            </Tooltip>
            {canCreate && (
              <Button
                variant="contained"
                startIcon={<UploadSimpleIcon />}
                onClick={() => handleEdit({ action: 'create' })}
              >
                上传 JSON
              </Button>
            )}
          </Stack>
        }
      />
      {(store.error || error) && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {store.error || error}
        </Alert>
      )}
      {message && !store.error && (
        <Alert severity="success" onClose={() => setMessage('')} sx={{ mb: 2 }}>
          {message}
        </Alert>
      )}
      <Surface>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 220px 160px' },
            gap: 2,
            p: 2,
          }}
        >
          <TextField
            fullWidth
            size="small"
            label="搜索配置名称或文件名"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
          <TextField
            select
            size="small"
            fullWidth
            value={group}
            label="互通组"
            onChange={(e) => {
              setGroup(e.target.value);
              setPage(0);
            }}
          >
            <MenuItem value="">全部互通组</MenuItem>
            {data?.scopes.map((s) => (
              <MenuItem key={s.id} value={s.id}>
                {s.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            fullWidth
            label="绑定状态"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(0);
            }}
          >
            <MenuItem value="">全部状态</MenuItem>
            <MenuItem value="bound">已绑定</MenuItem>
            <MenuItem value="free">未绑定</MenuItem>
          </TextField>
        </Box>
        {store.loading && <LinearProgress />}
        <TableContainer>
          <Table sx={{ minWidth: 920 }}>
            <TableHead>
              <TableRow>
                {['配置名称', '商品', '礼包', '回收', '关联互通组', '更新时间', '操作'].map((x) => (
                  <TableCell key={x}>{x}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {filtered.slice(current * 10, current * 10 + 10).map(({ file, groups, latest }) => (
                <TableRow hover key={file.id}>
                  <TableCell>
                    <Stack direction="row" alignItems="center" spacing={1.5}>
                      <FileCodeIcon size={24} />
                      <Box sx={{ maxWidth: 260, overflowWrap: 'anywhere' }}>
                        <Typography fontWeight={600}>{file.name}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          {latest.filename}
                        </Typography>
                      </Box>
                    </Stack>
                  </TableCell>
                  <TableCell>{latest.items}</TableCell>
                  <TableCell>{latest.kits}</TableCell>
                  <TableCell>{latest.sell}</TableCell>
                  <TableCell sx={{ maxWidth: 350 }}>
                    <Stack direction="row" gap={1} flexWrap="wrap">
                      {groups.length ? (
                        groups.map((s) => (
                          <Chip
                            key={s.id}
                            size="small"
                            label={s.name + ' · ' + s.key}
                            onClick={
                              s.editable ? () => handleEdit({ action: 'key', scope: s }) : undefined
                            }
                          />
                        ))
                      ) : (
                        <Typography color="text.secondary" variant="body2">
                          未绑定
                        </Typography>
                      )}
                    </Stack>
                  </TableCell>
                  <TableCell>{date(latest.updatedAt)}</TableCell>
                  <TableCell>
                    <Stack direction="row" alignItems="center">
                      {file.editable && (
                        <>
                          <Button onClick={() => handleEdit({ action: 'bind', file })}>绑定</Button>
                          <Button onClick={() => handleEdit({ action: 'replace', file })}>
                            更新
                          </Button>
                        </>
                      )}
                      <IconButton
                        aria-label={file.name + ' 更多操作'}
                        onClick={(e) => setMenu({ element: e.currentTarget, file })}
                      >
                        <DotsThreeIcon />
                      </IconButton>
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
              {!filtered.length && !store.loading && (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 7 }}>
                    {data?.files.length ? '没有匹配的配置' : '暂无商城配置'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
        <TablePagination
          component="div"
          count={filtered.length}
          page={current}
          rowsPerPage={10}
          rowsPerPageOptions={[10]}
          onPageChange={(_, p) => setPage(p)}
          labelDisplayedRows={({ count, from, to }) => from + '–' + to + ' / ' + count + ' 个配置'}
        />
      </Surface>
      {menu && (
        <Menu open anchorEl={menu.element} onClose={() => setMenu(undefined)}>
          <MenuItem
            onClick={() => {
              setMenu(undefined);
              void download(menu.file.versions[0]!).catch((e) => setError(errorText(e)));
            }}
          >
            下载 JSON
          </MenuItem>
          <MenuItem onClick={() => handleEdit({ action: 'history', file: menu.file })}>
            历史版本
          </MenuItem>
          {menu.file.editable && (
            <MenuItem onClick={() => handleEdit({ action: 'rename', file: menu.file })}>
              重命名
            </MenuItem>
          )}
          {menu.file.editable && (
            <MenuItem
              sx={{ color: 'error.main' }}
              disabled={data?.scopes.some((s) => s.fileId === menu.file.id)}
              onClick={() => handleEdit({ action: 'delete', file: menu.file })}
            >
              删除
            </MenuItem>
          )}
        </Menu>
      )}
      {edit && data && (
        <Editor
          key={edit.action}
          edit={edit}
          data={data}
          onClose={() => setEdit(undefined)}
          onSaved={handleSaved}
          onEdit={handleEdit}
        />
      )}
    </>
  );
}
