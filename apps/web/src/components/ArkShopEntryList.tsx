import { memo, useCallback, useMemo, useState } from 'react';
import { Box, Button, Divider, Stack, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { useTranslation } from 'react-i18next';
import type { Json } from '@ark-control/common';

type ShopEntry = [id: string, value: Record<string, Json>];

interface EntryActions {
  category: string;
  canEdit: boolean;
  onEdit: (category: string, id: string, value: Record<string, Json>) => void;
  onRemove: (category: string, id: string) => void;
}

const virtualizationThreshold = 40;

function entryName([id, value]: ShopEntry) {
  return String(value.Description || id);
}

function EntryRow({
  entry,
  category,
  canEdit,
  onEdit,
  onRemove,
}: EntryActions & { entry: ShopEntry }) {
  const { t } = useTranslation();
  const [id, value] = entry;
  return (
    <Box sx={{ pt: 2 }}>
      <Divider sx={{ mb: 2 }} />
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={1}>
        <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <Typography fontWeight={650}>{entryName(entry)}</Typography>
          <Typography variant="body2" color="text.secondary">
            {value.ItemNumber ? '#' + String(value.ItemNumber) + ' · ' : ''}
            {id} ·{' '}
            {category === 'Kits'
              ? t('初始次数') + ' ' + String(value.DefaultAmount ?? 0)
              : category === 'SellItems'
                ? t('每份') +
                  ' ' +
                  String(value.Amount ?? 1) +
                  ' · ' +
                  t('回收价') +
                  ' ' +
                  String(value.Price ?? '—')
                : t('基础价') + ' ' + String(value.Price ?? '—')}{' '}
            · {String(value.Type ?? category)}
            {category === 'Kits' &&
              typeof value.Points === 'number' &&
              ' · ' + value.Points.toLocaleString('zh-CN') + ' 金币'}
            {typeof value.Permissions === 'string' && ' · ' + value.Permissions}
            {category === 'ShopItems' &&
              value.Permissions &&
              typeof value.Permissions === 'object' &&
              ' · ' + t('独立倍率')}
          </Typography>
        </Box>
        <Stack direction="row" sx={{ flexShrink: 0, flexWrap: 'wrap' }}>
          <Button size="small" disabled={!canEdit} onClick={() => onEdit(category, id, value)}>
            {t('编辑')}
          </Button>
          <Button
            size="small"
            color="error"
            disabled={!canEdit}
            onClick={() => onRemove(category, id)}
          >
            {t('删除草稿条目')}
          </Button>
        </Stack>
      </Stack>
    </Box>
  );
}

function VirtualizedProducts({ rows, ...actions }: EntryActions & { rows: ShopEntry[] }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('sm'));
  const [scrollMargin, setScrollMargin] = useState(0);
  const getItemKey = useCallback((index: number) => rows[index]![0], [rows]);
  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    getItemKey,
    estimateSize: () => (compact ? 132 : 88),
    overscan: 5,
    scrollMargin,
    useFlushSync: false,
  });

  const observeList = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const measureOffset = () =>
      setScrollMargin(element.getBoundingClientRect().top + window.scrollY);
    measureOffset();
    // Toolbar and host notices can change the position of the list within the page.
    const observer = new ResizeObserver(measureOffset);
    observer.observe(element.closest('main') ?? document.body);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={observeList}
      role="list"
      aria-label={t('商品')}
      style={{ position: 'relative', height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((item) => (
        <div
          key={item.key}
          role="listitem"
          aria-posinset={item.index + 1}
          aria-setsize={rows.length}
          data-index={item.index}
          ref={virtualizer.measureElement}
          style={{
            position: 'absolute',
            insetInline: 0,
            top: 0,
            transform: `translateY(${item.start - scrollMargin}px)`,
          }}
        >
          <EntryRow entry={rows[item.index]!} {...actions} />
        </div>
      ))}
    </div>
  );
}

function ArkShopEntryList({
  entries,
  collapsed,
  ...actions
}: EntryActions & { entries?: Json; collapsed: boolean }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const rows = useMemo(() => {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return [];
    return Object.entries(entries).filter(
      (entry): entry is ShopEntry =>
        !!entry[1] && typeof entry[1] === 'object' && !Array.isArray(entry[1]),
    );
  }, [entries]);
  const matches = useMemo(
    () =>
      query
        ? rows.filter(
            (entry) =>
              entry[0].toLowerCase().includes(query) ||
              String(entry[1].ItemNumber ?? '') === query ||
              String(entry[1].GroupId ?? '')
                .toLowerCase()
                .includes(query) ||
              entryName(entry).toLowerCase().includes(query),
          )
        : rows,
    [query, rows],
  );
  const handleSearchChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setSearch(event.target.value);
  }, []);

  if (collapsed) return null;
  const products = actions.category === 'ShopItems';
  return (
    <>
      {products && (
        <TextField
          type="search"
          size="small"
          label={t('搜索商品名称或 ID')}
          value={search}
          onChange={handleSearchChange}
          fullWidth
          sx={{ mt: 2, maxWidth: 360 }}
        />
      )}
      {products && query && !matches.length && (
        <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          {t('未找到匹配的商品。')}
        </Typography>
      )}
      {products && matches.length > virtualizationThreshold ? (
        <VirtualizedProducts rows={matches} {...actions} />
      ) : (
        matches.map((entry) => <EntryRow key={entry[0]} entry={entry} {...actions} />)
      )}
    </>
  );
}

export default memo(ArkShopEntryList);
