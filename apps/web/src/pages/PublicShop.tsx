import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useParams, useSearchParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Chip,
  Container,
  Divider,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Pagination,
  Snackbar,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import {
  BookOpenIcon,
  MagnifyingGlassIcon,
  CoinsIcon,
  CopyIcon,
  MinusIcon,
  PlusIcon,
  PackageIcon,
  PawPrintIcon,
  EggIcon,
  HammerIcon,
  SwordIcon,
  ShieldIcon,
  LeafIcon,
  FlaskIcon,
  ScrollIcon,
  CrosshairIcon,
  DiamondIcon,
  CheckIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { getPublicShop } from '@/api';
import { copyText, Empty, PageHeading, PageLoading, Surface } from '@/components';
import type { ChangeEvent, FocusEvent } from 'react';
import { unitPrice, offerName, maxCoinChange } from '@ark-control/common';
import type { PublicShop, PublicProduct } from '@ark-control/common';

const columns = {
  display: 'grid',
  gridTemplateColumns: { xs: 'minmax(0,1fr) 122px auto', md: 'minmax(0,1fr) 140px 132px 124px' },
  alignItems: 'center',
  gap: { xs: 1, sm: 2, md: 3 },
  '@media (max-width:379px)': { gridTemplateColumns: '1fr 1fr' },
  px: { xs: 1.5, sm: 3 },
};

const icons: Record<string, typeof PackageIcon> = {
  creature: PawPrintIcon,
  breeding: EggIcon,
  egg: EggIcon,
  structure: HammerIcon,
  weapon: SwordIcon,
  armor: ShieldIcon,
  seed: LeafIcon,
  consumable: FlaskIcon,
  blueprint: ScrollIcon,
  ammo: CrosshairIcon,
  resource: DiamondIcon,
};
const pageSize = 24;
const money = new Intl.NumberFormat('zh-CN');

function ProductRow({
  item,
  tab,
  label,
  command,
  onCopy,
}: {
  item: PublicProduct;
  tab: 'items' | 'kits' | 'sellItems';
  label: string;
  command: string;
  onCopy: (value: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState('1');
  const [copied, setCopied] = useState('');
  const quantity = Math.min(item.maxQuantity, Math.max(1, Number(value) || 1));
  const Icon = Object.hasOwn(icons, item.resourceType) ? icons[item.resourceType]! : PackageIcon;
  // A shared number can resolve to a higher public price for a player without this offer.
  const product = item.restricted ? item.key : (item.number ?? item.key);
  const kit = tab === 'kits';
  const sell = tab === 'sellItems';
  const instruction = (kit ? [command, product] : [command, product, quantity]).join(' ');
  const name = item.description.startsWith(label + '-')
    ? item.description.slice(label.length + 1)
    : item.description;
  const parts = name.split(
    /-(?:Kit|Creature|Resource|Structure|Weapon|Armor|Blueprint|Consumable|Saddle|Unlock|Meat|Egg|Kibble|Seed|Ammo)-/,
  );
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleDecreaseClick = useCallback(() => setValue(String(quantity - 1)), [quantity]);
  const handleIncreaseClick = useCallback(() => setValue(String(quantity + 1)), [quantity]);
  const handleQuantityFocus = useCallback(
    (e: FocusEvent<HTMLInputElement>) => e.target.select(),
    [],
  );
  const handleQuantityBlur = useCallback(() => setValue(String(quantity)), [quantity]);
  const handleQuantityChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const n = e.target.value;
      if (/^\d*$/.test(n)) setValue(n === '' ? '' : String(Math.min(item.maxQuantity, Number(n))));
    },
    [item.maxQuantity],
  );
  const handleCopyClick = useCallback(async () => {
    if (await onCopy(instruction)) setCopied(instruction);
  }, [instruction, onCopy]);
  return (
    <Box
      component="li"
      sx={{
        ...columns,
        py: 2,
        borderTop: 1,
        borderColor: 'divider',
        '&:hover': { bgcolor: 'action.hover' },
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        gap={1.5}
        sx={{ minWidth: 0, gridColumn: { xs: '1/-1', md: 'auto' } }}
      >
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
            width: 40,
            height: 40,
            borderRadius: 2,
            color: 'primary.main',
            bgcolor: 'action.hover',
          }}
        >
          <Icon size={23} weight="duotone" />
        </Box>
        <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
            <Typography fontWeight={650}>{parts[0]}</Typography>
            {item.restricted && (
              <Chip label={item.requirement || 'VIP'} color="primary" variant="outlined" />
            )}
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {item.number !== null ? '#' + item.number : item.key} · {label}
            {parts[1] && ' · ' + parts[1]}
            {sell && ` · 每份 ${money.format(item.amount ?? 1)} 件`}
            {item.minLevel > 1 && ' · ≥ Lv.' + item.minLevel}
            {item.maxLevel < 999 && ' · ≤ Lv.' + item.maxLevel}
          </Typography>
        </Box>
      </Stack>
      <Stack
        direction="row"
        gap={0.75}
        alignItems="center"
        justifyContent={{ xs: 'flex-start', md: 'flex-end' }}
        sx={{ color: 'primary.main', '@media (max-width:379px)': { gridColumn: '1/-1' } }}
      >
        {(!kit || !!item.points) && <CoinsIcon size={18} weight="duotone" />}
        <Typography
          component="span"
          color="text.primary"
          fontWeight={600}
          title={t('金币')}
          sx={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}
        >
          {kit
            ? item.points
              ? '+' + money.format(item.points)
              : t('领取')
            : (sell ? '+' : '') + money.format(item.price * quantity)}
        </Typography>
      </Stack>
      {kit ? (
        <Typography textAlign="center">初始 {item.amount} 次</Typography>
      ) : (
        <TextField
          value={value === '' ? '' : String(quantity)}
          disabled={item.maxQuantity === 1}
          onFocus={handleQuantityFocus}
          onBlur={handleQuantityBlur}
          onChange={handleQuantityChange}
          slotProps={{
            htmlInput: { 'aria-label': sell ? t('回收份数') : t('购买数量'), inputMode: 'numeric' },
            input: {
              sx: { px: 0.5, '& input': { textAlign: 'center', px: 0 } },
              startAdornment: (
                <InputAdornment position="start" sx={{ mr: 0 }}>
                  <IconButton
                    size="small"
                    aria-label={t('减少数量')}
                    disabled={quantity <= 1}
                    onClick={handleDecreaseClick}
                  >
                    <MinusIcon size={16} />
                  </IconButton>
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end" sx={{ ml: 0 }}>
                  <IconButton
                    size="small"
                    aria-label={t('增加数量')}
                    disabled={quantity >= item.maxQuantity}
                    onClick={handleIncreaseClick}
                  >
                    <PlusIcon size={16} />
                  </IconButton>
                </InputAdornment>
              ),
            },
          }}
        />
      )}
      <Button
        variant="outlined"
        title={instruction}
        onClick={handleCopyClick}
        startIcon={copied === instruction ? <CheckIcon size={17} /> : <CopyIcon size={17} />}
        sx={{ whiteSpace: 'nowrap', px: 1 }}
      >
        {copied === instruction ? t('已复制') : t('复制指令')}
      </Button>
    </Box>
  );
}
const Product = memo(ProductRow);

function useFilters() {
  const [type, setType] = useState('');
  const [query, setQuery] = useState('');
  return { type, setType, query, setQuery };
}
type ViewProps = { personal: boolean; filters: ReturnType<typeof useFilters> };

function Catalog({ shop, personal, filters }: { shop: PublicShop } & ViewProps) {
  const { t } = useTranslation();
  const { query, setQuery, setType } = filters;
  const type = shop.resourceTypes.some((t) => t.resourceType === filters.type) ? filters.type : '';
  const [showOffers, setShowOffers] = useState(false);
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState('');
  const [manual, setManual] = useState('');
  const [tab, setTab] = useState<'items' | 'kits' | 'sellItems'>('items');
  const products = tab === 'items';
  const label = products ? '商品' : tab === 'kits' ? '礼包' : '回收';
  const requested = params
    .get('vip')
    ?.replace(/^(\d+)$/, 'vip$1')
    .toLowerCase();
  const tier =
    shop.priceMultipliers && !personal
      ? (shop.vipLevels.find((k) => k.toLowerCase() === requested) ?? 'Default')
      : (shop.previewVip ?? 'Default');
  const priceMultiplier = shop.priceMultipliers?.[tier] ?? 1;
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return shop[tab]
      .filter(
        (i) =>
          (!products || personal || shop.previewVip || showOffers || !i.restricted) &&
          (!products || !type || type === i.resourceType) &&
          (!term ||
            i.description.toLowerCase().includes(term) ||
            i.key.toLowerCase().includes(term) ||
            (i.number !== null && String(i.number) === term)),
      )
      .map((i) => {
        if (!products || i.basePrice === undefined) return i;
        const rate = i.multipliers?.[tier] ?? priceMultiplier;
        const price = unitPrice(i.basePrice, rate);
        return {
          ...i,
          price,
          description: offerName(i.description, tier, rate),
          maxQuantity: i.singleOnly ? 1 : Math.min(10000, Math.floor(maxCoinChange / price)),
        };
      });
  }, [shop, personal, showOffers, type, query, tab, products, tier, priceMultiplier]);
  const labels = new Map(shop.resourceTypes.map((t) => [t.resourceType, t.description]));
  const handleCopy = useCallback(
    async (text: string) => {
      try {
        await copyText(text);
        setManual('');
        setNotice(t('已复制') + '  ' + text);
        return true;
      } catch {
        setManual(text);
        return false;
      }
    },
    [t],
  );
  const handleTypeChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      setType(e.target.value);
      setPage(1);
    },
    [setType],
  );
  const handleQueryChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      setQuery(e.target.value);
      setPage(1);
    },
    [setQuery],
  );
  const setPriceMultiplier = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const next = new URLSearchParams(params);
      if (e.target.value) next.set('vip', e.target.value);
      else next.delete('vip');
      setParams(next, { replace: true });
    },
    [params, setParams],
  );
  const handleOffersChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    setShowOffers(e.target.checked);
    setPage(1);
  }, []);
  const handlePageChange = useCallback((_: ChangeEvent<unknown>, n: number) => {
    setPage(n);
    window.scrollTo(0, 0);
  }, []);
  const handleNoticeClose = useCallback(() => setNotice(''), []);
  const hasTiers = !personal && shop.vipLevels.length > 0;
  return (
    <>
      <Surface>
        <Tabs
          value={tab}
          onChange={(_, next) => {
            setTab(next);
            setPage(1);
            setQuery('');
            setManual('');
          }}
          sx={{ px: 2, borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab label={t('商品')} value="items" />
          <Tab label={t('礼包')} value="kits" />
          <Tab label={t('回收')} value="sellItems" />
        </Tabs>
        <Stack
          direction="row"
          alignItems="center"
          flexWrap="wrap"
          gap={2}
          sx={{ p: { xs: 2, sm: 3 } }}
        >
          {products && (
            <TextField
              select
              label={t('商品种类')}
              value={type}
              onChange={handleTypeChange}
              sx={{ flex: { xs: '1 1 120px', md: '0 0 164px' } }}
              slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
            >
              <MenuItem value="">{t('全部种类')}</MenuItem>
              {shop.resourceTypes.map((option) => (
                <MenuItem key={option.resourceType} value={option.resourceType}>
                  {option.description}
                </MenuItem>
              ))}
            </TextField>
          )}
          {products && hasTiers && (
            <TextField
              select
              label={t('VIP 等级')}
              value={tier === 'Default' ? '' : tier}
              onChange={setPriceMultiplier}
              sx={{ flex: { xs: '1 1 120px', md: '0 0 148px' } }}
              slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
            >
              <MenuItem value="">{t('普通玩家')}</MenuItem>
              {shop.vipLevels.map((level) => (
                <MenuItem key={level} value={level}>
                  {level.toUpperCase()}
                </MenuItem>
              ))}
            </TextField>
          )}
          <TextField
            type="search"
            label={t('搜索' + label)}
            placeholder={t('名称、编号或 Key')}
            value={query}
            onChange={handleQueryChange}
            sx={{ flex: { xs: '1 1 100%', sm: '1 1 220px' } }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <MagnifyingGlassIcon size={18} />
                  </InputAdornment>
                ),
              },
            }}
          />
          {products && !shop.priceMultipliers && hasTiers && !shop.previewVip && (
            <FormControlLabel
              sx={{ mr: 0 }}
              control={<Switch size="small" checked={showOffers} onChange={handleOffersChange} />}
              label={t('显示全部报价')}
            />
          )}
          <Chip sx={{ ml: 'auto' }} label={t('共 {{total}} 项', { total: rows.length })} />
        </Stack>
        {manual && (
          <Alert severity="warning" sx={{ mx: 2, mb: 2 }}>
            {t('请手动复制')}{' '}
            <Box component="code" sx={{ userSelect: 'all' }}>
              {manual}
            </Box>
          </Alert>
        )}
        <Box
          sx={{
            ...columns,
            display: { xs: 'none', md: 'grid' },
            py: 1.5,
            typography: 'body2',
            color: 'text.secondary',
            bgcolor: 'action.hover',
            textAlign: 'center',
          }}
        >
          <Box textAlign="left">{t(label)}</Box>
          <Box textAlign="right">
            {tab === 'kits'
              ? t('领取内容')
              : tab === 'sellItems'
                ? t('回收所得 · 金币')
                : t('合计 · 金币')}
          </Box>
          <Box>{tab === 'kits' ? t('初始次数') : t('数量 / 份')}</Box>
          <Box>{t('游戏指令')}</Box>
        </Box>
        <Box component="ul" sx={{ p: 0, m: 0, listStyle: 'none' }}>
          {rows.slice((page - 1) * pageSize, page * pageSize).map((i) => (
            <Product
              key={tab + ':' + i.key}
              tab={tab}
              item={i}
              label={products ? (labels.get(i.resourceType) ?? i.resourceType) : label}
              command={
                products ? shop.command : tab === 'kits' ? shop.kitCommand : shop.sellCommand
              }
              onCopy={handleCopy}
            />
          ))}
        </Box>
        {!rows.length && <Empty title={'没有符合条件的' + label} />}
        {rows.length > pageSize && (
          <>
            <Divider />
            <Stack alignItems="center" py={2}>
              <Pagination
                color="primary"
                count={Math.ceil(rows.length / pageSize)}
                page={page}
                siblingCount={0}
                onChange={handlePageChange}
              />
            </Stack>
          </>
        )}
      </Surface>
      <Snackbar
        autoHideDuration={2200}
        open={!!notice}
        onClose={handleNoticeClose}
        message={notice}
      />
    </>
  );
}

function PublicView({ url, personal, filters }: { url: string } & ViewProps) {
  const [loaded, setLoaded] = useState<{ url: string; shop: PublicShop }>();
  const shop = loaded?.shop.priceMultipliers || loaded?.url === url ? loaded?.shop : undefined;
  // The v7 response contains every tier. Only legacy offers need a new request on VIP changes.
  const requestUrl = loaded?.shop.priceMultipliers ? loaded.url : url;
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  const { t } = useTranslation();
  const handleRetryClick = useCallback(() => {
    setError('');
    setRetry((n) => n + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    getPublicShop(requestUrl, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setLoaded({ url: requestUrl, shop: result });
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : '商店暂时不可用。');
      });
    return () => controller.abort();
  }, [requestUrl, retry]);
  if (error)
    return (
      <Alert
        severity="error"
        action={
          <Button color="inherit" size="small" onClick={handleRetryClick}>
            {t('重试')}
          </Button>
        }
      >
        {t(error)}
      </Alert>
    );
  return shop ? <Catalog shop={shop} personal={personal} filters={filters} /> : <PageLoading />;
}

export default function PublicShopPage() {
  const { groupId = '' } = useParams();
  const [params] = useSearchParams();
  const filters = useFilters();
  const query = new URLSearchParams();
  for (const key of ['steamid', 'workspace', 'vip'])
    if (params.has(key)) query.set(key, params.get(key)!);
  const personal = query.has('steamid');
  if (personal) query.delete('vip');

  const url = '/shop-public/' + encodeURIComponent(groupId) + (query.size ? '?' + query : '');
  const description = personal
    ? '已按玩家权限显示价格。复制指令后，粘贴到游戏聊天框发送。'
    : query.has('vip')
      ? '正在预览该等级的商品价格。复制指令后，粘贴到游戏聊天框发送。'
      : '按份购买，实际价格以游戏内结算为准。复制指令后，粘贴到游戏聊天框发送。';
  return (
    <Container component="main" maxWidth="lg" sx={{ py: { xs: 3, md: 5 } }}>
      <PageHeading
        title="方舟商店"
        description={description}
        action={
          <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
            <Chip label={groupId} variant="outlined" color="primary" sx={{ maxWidth: '100%' }} />
            <Button
              component={RouterLink}
              to="/guides/structures-kav"
              startIcon={<BookOpenIcon size={18} />}
            >
              Structures Kav
            </Button>
          </Stack>
        }
      />
      <PublicView
        key={JSON.stringify([groupId, params.get('workspace'), params.get('steamid')])}
        url={url}
        personal={personal}
        filters={filters}
      />
    </Container>
  );
}
