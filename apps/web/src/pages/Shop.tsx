import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  Alert,
  FormControlLabel,
  Switch,
  Box,
  Button,
  Chip,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { ArrowSquareOutIcon, CaretDownIcon, CaretUpIcon, InfoIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  arkShopUiKeys,
  arkShopUiKeySchema,
  instanceTarget,
  publicShopConfig,
  shopRecord,
  validateShopConfig,
} from '@ark-control/common';
import type { Json } from '@ark-control/common';

import { useManagementStore, useUiStore, useWorkspaceStore } from '@/store';
import {
  ArkShopEntryList,
  FormDialog,
  ManagementScope,
  PageHeading,
  ShopPublishDialog,
  Surface,
} from '@/components';
import type { FormValues } from '@/components';
import { useWorkspaceCan, useWorkspaceSelection } from '@/store/workspace-selection';

export default function Shop() {
  const { t } = useTranslation();
  const { scopeId, error, load } = useManagementStore();
  const instances = useWorkspaceStore((state) => state.data?.instances);
  const can = useWorkspaceCan();
  const instance = instances?.find(({ id }) => scopeId === `instance:${id}`);
  const target = scopeId.startsWith('cluster:')
    ? { kind: 'cluster' as const, clusterId: scopeId.slice(8) }
    : instance
      ? instanceTarget(instance)
      : { kind: 'map' as const, instanceId: scopeId.slice(9) };
  const canEdit = !!scopeId && can('shop.write', target);
  useEffect(() => {
    void load('full');
    const timer = setInterval(() => {
      if (!useManagementStore.getState().loading) void load('full');
    }, 8000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <>
      <PageHeading title="商店管理" description="按互通组管理游戏内商店。" />
      <ManagementScope />
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      {scopeId && (
        <>
          <Alert
            icon={<InfoIcon size={18} />}
            severity="info"
            sx={{ mb: 3 }}
            action={
              <Button
                component={Link}
                to={`/instances/plugins?${new URLSearchParams({ scopeId })}`}
                size="small"
                color="inherit"
                sx={{ whiteSpace: 'nowrap' }}
              >
                {t('安装依赖')}
              </Button>
            }
          >
            {t('金币和 VIP 由平台管理。游戏内购买需要 ASE ArkApi 和平台版 ArkShop。')}
          </Alert>
          <ArkShopEditor key={scopeId} canEdit={canEdit} />
        </>
      )}
    </>
  );
}

const categories = ['ShopItems', 'Kits', 'SellItems'] as const;
type ShopCategory = (typeof categories)[number];
const labels: Record<ShopCategory, string> = { ShopItems: '商品', Kits: '礼包', SellItems: '回收' };
const sample = JSON.stringify(
  {
    Type: 'item',
    Items: [
      {
        Amount: 1,
        Quality: 0,
        ForceBlueprint: false,
        Blueprint:
          "Blueprint'/Game/PrimalEarth/CoreBlueprints/Resources/PrimalItemResource_Stone.PrimalItemResource_Stone'",
      },
    ],
  },
  null,
  2,
);
function parseConfig(text: string): Record<string, Json> {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('商店配置必须是 JSON 对象。');
  return publicShopConfig(value as Record<string, Json>);
}
type Edit = { category: string; id: string; value: Record<string, Json> } | 'new' | null;

function ArkShopEditor({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation();
  const {
    data,
    scopeId,
    draftText,
    draftUiKey,
    draftRevision,
    dirty,
    load,
    setDraft,
    setDraftUiKey,
    saveDraft,
    resetDraft,
  } = useManagementStore();
  const workspace = useWorkspaceStore((state) => state.data);
  const workspaceId = useWorkspaceSelection((state) => state.active?.id);
  const notify = useUiStore((state) => state.notify);
  const [edit, setEdit] = useState<Edit>(null);
  const [collapsedLists, setCollapsedLists] = useState<Partial<Record<ShopCategory, boolean>>>({});
  const listPrefix = useId();
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [editingTiers, setEditingTiers] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const { config, parseError } = useMemo(() => {
    let config: Record<string, Json> = {};
    try {
      config = parseConfig(draftText || '{}');
      return { config, parseError: validateShopConfig(config).join('\n') };
    } catch (failure) {
      return { config, parseError: failure instanceof Error ? failure.message : t('配置无效。') };
    }
  }, [draftText, t]);
  const close = useCallback(() => setEdit(null), []);
  const add = useCallback(() => setEdit('new'), []);
  const handleToggleList = useCallback((category: ShopCategory) => {
    setCollapsedLists((current) => ({ ...current, [category]: !current[category] }));
  }, []);
  const change = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
    [setDraft],
  );
  const handleHotkey = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const key = arkShopUiKeySchema.safeParse(event.target.value);
      if (key.success) setDraftUiKey(key.data);
    },
    [setDraftUiKey],
  );
  const importClick = useCallback(() => fileRef.current?.click(), []);
  const importFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        if (file.size > 1000000) throw new Error(t('配置文件不能超过 1 MB。'));
        const input = parseConfig(await file.text());
        const errors = validateShopConfig(input);
        if (errors.length) throw new Error(errors.join('\n'));
        setDraft(JSON.stringify(input, null, 2));
        notify(t('已导入草稿，请核对后保存。'));
      } catch (failure) {
        notify(failure instanceof Error ? failure.message : t('导入失败。'), 'error');
      } finally {
        event.target.value = '';
      }
    },
    [setDraft, notify, t],
  );
  const exportFile = useCallback(() => {
    try {
      const safe = parseConfig(draftText);
      const blob = new Blob([JSON.stringify(safe, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'ArkShop.config.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : t('导出失败。'), 'error');
    }
  }, [draftText, notify, t]);
  const save = useCallback(async () => {
    setBusy(true);
    try {
      await saveDraft();
      notify(t('商店草稿已保存。'));
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : t('保存失败。'), 'error');
    } finally {
      setBusy(false);
    }
  }, [saveDraft, notify, t]);
  const handlePublish = useCallback(async () => {
    if (dirty) await save();
    const current = useManagementStore.getState();
    if (current.scopeId === scopeId && !current.dirty) setPublishing(true);
  }, [dirty, save, scopeId]);
  const openItem = useCallback(
    (category: string, id: string, value: Record<string, Json>) => setEdit({ category, id, value }),
    [],
  );
  const removeItem = useCallback(
    (category: string, id: string) => {
      const draft = parseConfig(draftText);
      const section = draft[category];
      if (section && typeof section === 'object' && !Array.isArray(section)) {
        delete section[id];
        setDraft(JSON.stringify(draft, null, 2));
      }
    },
    [draftText, setDraft],
  );
  const submit = useCallback(
    async (values: FormValues) => {
      const draft = parseConfig(draftText);
      const category = String(values.category);
      const id = String(values.id).trim();
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(id))
        throw new Error(t('商品 ID 只能使用字母、数字、下划线和短横线。'));
      const section =
        draft[category] && typeof draft[category] === 'object' && !Array.isArray(draft[category])
          ? (draft[category] as Record<string, Json>)
          : {};
      if ((edit === 'new' || (typeof edit === 'object' && edit?.id !== id)) && section[id])
        throw new Error(t('商品 ID 已存在。'));
      const value: unknown = JSON.parse(String(values.definition));
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error(t('商品定义必须是 JSON 对象。'));
      if (category !== 'Kits' && !String(values.price ?? '').trim())
        throw new Error(t('请填写价格。'));
      const item = {
        ...value,
        ...(category === 'Kits' && String(values.points ?? '').trim()
          ? { Points: Number(values.points) }
          : {}),
        Description: String(values.description),
        ...(category === 'Kits' && String(values.price ?? '').trim() === ''
          ? {}
          : { Price: Number(values.price) }),
      };
      if (edit && typeof edit === 'object' && (edit.id !== id || edit.category !== category)) {
        const previous = draft[edit.category];
        if (previous && typeof previous === 'object' && !Array.isArray(previous))
          delete previous[edit.id];
      }
      section[id] = item;
      draft[category] = section;
      const errors = validateShopConfig(draft);
      if (errors.length) throw new Error(errors.join('\n'));
      setDraft(JSON.stringify(draft, null, 2));
    },
    [edit, t, draftText, setDraft],
  );
  const targets = data?.scopes.find((scope) => scope.id === scopeId)?.instanceIds ?? [];
  const synced =
    data?.links.filter(
      (link) => link.platformPublication === data.platformPublication && !link.syncError,
    ).length ?? 0;
  const errors = data?.links.filter((link) => link.syncError) ?? [];
  const tiers = shopRecord(shopRecord(config.General).Permissions);
  const changeStackKits = useCallback(
    (_: React.ChangeEvent<HTMLInputElement>, checked: boolean) => {
      const draft = parseConfig(draftText);
      draft.General = { ...shopRecord(draft.General), StackKits: checked };
      setDraft(JSON.stringify(draft, null, 2));
    },
    [draftText, setDraft],
  );
  const current = edit && typeof edit === 'object' ? edit : null;
  return (
    <>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {t('同一互通组共享商品、礼包、回收和热键。草稿仅在发布后生效。')}
      </Typography>
      <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center" sx={{ mb: 3 }}>
        <Chip label={`${t('草稿版本')} ${draftRevision}${dirty ? ' · ' + t('未保存') : ''}`} />
        <Chip
          label={`${t('已发布版本')} ${!data?.platformPublication ? '—' : (data?.shop?.publishedRevision ?? '—')}`}
        />
        <TextField
          select
          size="small"
          label={t('打开商店热键')}
          value={draftUiKey ?? ''}
          onChange={handleHotkey}
          disabled={!canEdit || busy || !scopeId}
          sx={{ minWidth: 144 }}
        >
          {arkShopUiKeys.map((key) => (
            <MenuItem key={key} value={key}>
              {key}
            </MenuItem>
          ))}
        </TextField>
        {scopeId.startsWith('cluster:') && data?.platformPublication && workspaceId && (
          <Button
            component={Link}
            variant="outlined"
            startIcon={<ArrowSquareOutIcon size={18} />}
            target="_blank"
            rel="noopener noreferrer"
            to={
              '/shop-public/' +
              encodeURIComponent(scopeId.slice(8)) +
              '?workspace=' +
              encodeURIComponent(workspaceId)
            }
          >
            {t('打开公开商店')}
          </Button>
        )}
        <Button disabled={!canEdit} onClick={importClick}>
          {t('导入 JSON')}
        </Button>
        <Button onClick={exportFile}>{t('导出 JSON')}</Button>
        <Button disabled={!dirty} onClick={resetDraft}>
          {t('放弃草稿修改')}
        </Button>
        <Button disabled={!canEdit || busy || !scopeId || !!parseError} onClick={() => void save()}>
          {t('保存草稿')}
        </Button>
        <Button
          variant="contained"
          disabled={!canEdit || busy || (!draftRevision && !dirty) || !scopeId || !!parseError}
          onClick={() => void handlePublish()}
        >
          {t('发布共享配置')}
        </Button>
        <input
          type="file"
          accept="application/json,.json"
          ref={fileRef}
          hidden
          onChange={(event) => void importFile(event)}
        />
      </Stack>
      {data?.platformPublication && (
        <Typography variant="body2" color="text.secondary">
          {t('已同步')} {synced} / {targets.length} · {t('停服地图将在启动时同步')}
        </Typography>
      )}
      {errors.map((link) => (
        <Alert key={link.id} severity="warning" sx={{ mt: 1 }}>
          {workspace?.instances.find((i) => i.id === link.id)?.name ?? link.id} · {link.syncError}
        </Alert>
      ))}
      {parseError && (
        <Alert severity="error" sx={{ my: 2, whiteSpace: 'pre-wrap' }}>
          {parseError}
        </Alert>
      )}
      <Stack gap={3} sx={{ mt: 3 }}>
        {Object.keys(tiers).length > 0 && (
          <Surface>
            <Stack gap={2} sx={{ p: 3 }}>
              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Typography variant="h5">{t('VIP 价格与礼包')}</Typography>
                <Button disabled={!canEdit || !!parseError} onClick={() => setEditingTiers(true)}>
                  {t('编辑倍率')}
                </Button>
              </Stack>
              <Typography variant="body2" color="text.secondary">
                每份价格按基础价乘以倍率，四舍五入到整数金币，最低 1 金币。商品 Permissions
                中同等级的倍率优先，填 1 可取消该等级折扣。
              </Typography>
              <Box>
                <FormControlLabel
                  control={
                    <Switch
                      checked={shopRecord(config.General).StackKits === true}
                      disabled={!canEdit || busy || !!parseError}
                      onChange={changeStackKits}
                    />
                  }
                  label={t('高等级 VIP 可领取低等级礼包')}
                />
                <Typography variant="body2" color="text.secondary">
                  VIP1 → VIP5 → SVIP → SSVIP → SSSVIP →
                  GOD。各礼包次数独立，普通礼包和其他权限组不受影响。
                </Typography>
              </Box>
              <Stack direction="row" gap={1} flexWrap="wrap">
                {Object.entries(tiers).map(([key, row]) => (
                  <Chip
                    key={key}
                    variant="outlined"
                    label={
                      (key === 'Default' ? t('普通玩家') : key.toUpperCase()) +
                      ' × ' +
                      String(shopRecord(row).PriceMultiplier)
                    }
                  />
                ))}
              </Stack>
            </Stack>
          </Surface>
        )}
        {editingTiers && (
          <FormDialog
            title="编辑 VIP 价格倍率"
            fields={Object.keys(tiers).map((key) => ({
              key,
              label: key === 'Default' ? '普通玩家' : key.toUpperCase(),
              kind: 'number' as const,
              min: 0.000001,
              max: 1,
              step: '0.000001',
              required: true,
            }))}
            initial={Object.fromEntries(
              Object.entries(tiers).map(([key, row]) => [
                key,
                String(shopRecord(row).PriceMultiplier),
              ]),
            )}
            onClose={() => setEditingTiers(false)}
            onSubmit={async (values) => {
              const draft = parseConfig(draftText);
              const permissions = shopRecord(shopRecord(draft.General).Permissions);
              for (const [key, row] of Object.entries(permissions))
                shopRecord(row).PriceMultiplier = Number(values[key]);
              const errors = validateShopConfig(draft);
              if (errors.length) throw new Error(errors.join('\n'));
              setDraft(JSON.stringify(draft, null, 2));
            }}
          />
        )}
        {categories.map((category) => {
          const collapsed = collapsedLists[category] === true;
          const label = t(labels[category]);
          const listId = `${listPrefix}-${category}`;
          return (
            <Surface key={category}>
              <Box sx={{ p: 3 }}>
                <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                  <Typography variant="h5">{label}</Typography>
                  <Stack direction="row" alignItems="center" gap={0.5}>
                    <Button onClick={add} disabled={!canEdit || !!parseError}>
                      {t('新增条目')}
                    </Button>
                    <Tooltip title={t(collapsed ? '展开列表' : '收起列表')}>
                      <IconButton
                        size="small"
                        aria-label={t(collapsed ? '展开{{label}}列表' : '收起{{label}}列表', {
                          label,
                        })}
                        aria-expanded={!collapsed}
                        aria-controls={listId}
                        onClick={() => handleToggleList(category)}
                      >
                        {collapsed ? <CaretDownIcon size={18} /> : <CaretUpIcon size={18} />}
                      </IconButton>
                    </Tooltip>
                  </Stack>
                </Stack>
                <Box id={listId} hidden={collapsed}>
                  <ArkShopEntryList
                    category={category}
                    entries={config[category]}
                    collapsed={collapsed}
                    canEdit={canEdit}
                    onEdit={openItem}
                    onRemove={removeItem}
                  />
                </Box>
              </Box>
            </Surface>
          );
        })}
        <Surface>
          <Box sx={{ p: 3 }}>
            <Typography variant="h5" sx={{ mb: 2 }}>
              {t('完整配置')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {t('商品的物品蓝图、指令、礼包权限及定时奖励可在这里编辑，未知字段会保留。')}
            </Typography>
            <TextField
              label="ArkShop JSON"
              multiline
              minRows={12}
              maxRows={28}
              fullWidth
              disabled={!canEdit}
              value={draftText}
              onChange={change}
              slotProps={{ htmlInput: { spellCheck: false } }}
              sx={{ '& textarea': { fontFamily: 'monospace', fontSize: 13 } }}
            />
          </Box>
        </Surface>
      </Stack>
      {publishing && (
        <ShopPublishDialog
          scopeId={scopeId}
          revision={draftRevision}
          onClose={() => {
            setPublishing(false);
            void load();
          }}
          onPublished={() => {
            setPublishing(false);
            void load();
            notify(t('共享配置已发布，主机助手将自动同步。'));
          }}
        />
      )}
      {edit && (
        <FormDialog
          title={current ? '编辑条目' : '新增条目'}
          fields={(values) => [
            {
              key: 'category',
              label: '类别',
              kind: 'select',
              required: true,
              options: categories.map((value) => ({ value, label: labels[value] })),
            },
            { key: 'id', label: '条目 ID', required: true },
            { key: 'description', label: '描述', required: true },
            {
              key: 'price',
              label: '基础价格（仅领取的礼包留空）',
              kind: 'number',
              min: 0,
              step: '1',
              required: false,
            },
            ...(values.category === 'Kits'
              ? [
                  {
                    key: 'points',
                    label: '领取金币（纯金币礼包）',
                    kind: 'number' as const,
                    min: 1,
                    max: 100000000,
                    step: '1',
                    helper: '物品、生物或指令礼包请留空。金币和领取次数同时结算。',
                  },
                ]
              : []),
            {
              key: 'definition',
              label: '发放内容与其他字段（JSON）',
              kind: 'textarea',
              required: true,
              helper:
                '商品可用 Permissions 覆盖等级倍率，例如 { "vip1": 1, "svip": 0.8 }。未指定的等级使用 General.Permissions 中的 PriceMultiplier。礼包权限仍为字符串。纯金币礼包在上方填写领取金币，基础价格留空，定义中保留 DefaultAmount 和 Permissions。',
            },
          ]}
          initial={{
            category: current?.category ?? 'ShopItems',
            id: current?.id ?? '',
            description: String(current?.value.Description ?? ''),
            price: String(current?.value.Price ?? (current?.category === 'Kits' ? '' : 100)),
            points: String(current?.category === 'Kits' ? (current.value.Points ?? '') : ''),
            definition: current
              ? JSON.stringify(
                  Object.fromEntries(
                    Object.entries(current.value).filter(
                      ([key]) =>
                        !['Description', 'Price'].includes(key) &&
                        !(current.category === 'Kits' && key === 'Points'),
                    ),
                  ),
                  null,
                  2,
                )
              : sample,
          }}
          onClose={close}
          onSubmit={submit}
          submitLabel="写入草稿"
        />
      )}
    </>
  );
}
