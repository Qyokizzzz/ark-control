import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  Container,
  Divider,
  IconButton,
  InputAdornment,
  Link,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  MenuItem,
  Snackbar,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  ArrowSquareOutIcon,
  BookOpenIcon,
  CaretDownIcon,
  CubeIcon,
  EggIcon,
  HammerIcon,
  LeafIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PackageIcon,
  CrosshairIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { copyText, Empty, PageHeading, Surface } from '@/components';
import {
  categories,
  categoryList,
  entries,
  findEntries,
  kavPath,
  sources,
  workshop,
  changes,
} from '@/guides/structures-kav';
import { pagesDeployment } from '@/deployment';
import type { ChangeEvent } from 'react';
import type { Entry } from '@/guides/structures-kav';

const icons = {
  start: BookOpenIcon,
  build: HammerIcon,
  transfer: PackageIcon,
  farm: LeafIcon,
  breed: EggIcon,
  tek: CrosshairIcon,
  devices: BookOpenIcon,
  parts: CubeIcon,
};
const popular = [
  '地基',
  '温室',
  '一键拉取',
  '回收建筑',
  '高级转移',
  '专用存储',
  '孵蛋',
  '留痕',
  '寻龙',
];
const shortcuts = [{ id: '', label: '全部条目', count: entries.length }, ...categoryList];

function GuideEntry({
  entry,
  open,
  onToggle,
  onShare,
}: {
  entry: Entry;
  open: boolean;
  onToggle: (id: string) => void;
  onShare: (id: string) => void;
}) {
  const { t } = useTranslation();
  const Icon = icons[entry.category];
  const handleToggle = useCallback(() => onToggle(entry.id), [entry.id, onToggle]);
  const handleShareClick = useCallback(() => onShare(entry.id), [entry.id, onShare]);
  return (
    <Accordion
      component="article"
      expanded={open}
      onChange={handleToggle}
      disableGutters
      square
      slotProps={{ transition: { unmountOnExit: true } }}
      sx={{ '&:before': { display: 'none' }, '&+&': { borderTop: 1, borderColor: 'divider' } }}
    >
      <AccordionSummary
        id={'question-' + entry.id}
        aria-controls={'answer-' + entry.id}
        expandIcon={<CaretDownIcon size={18} />}
        sx={{ px: { xs: 2, sm: 3 }, py: 0.75, '&:hover': { bgcolor: 'action.hover' } }}
      >
        <Stack direction="row" gap={1.5} alignItems="flex-start" sx={{ pr: 1 }}>
          <Box
            sx={{
              p: 1,
              bgcolor: 'action.hover',
              color: 'primary.main',
              borderRadius: 2,
              lineHeight: 0,
              display: { xs: 'none', sm: 'block' },
            }}
          >
            <Icon size={22} weight="duotone" />
          </Box>
          <Box>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
              {categories[entry.category]} · {entry.name}
            </Typography>
            <Typography
              component="span"
              variant="h6"
              sx={{ fontWeight: 600, color: open ? 'primary.main' : 'text.primary' }}
            >
              {entry.title}
            </Typography>
            <Typography sx={{ mt: 0.75 }} color="text.secondary">
              {entry.answer}
            </Typography>
          </Box>
        </Stack>
      </AccordionSummary>
      <AccordionDetails sx={{ pl: { xs: 2, sm: 9.25 }, pr: { xs: 2, sm: 4 }, pt: 0, pb: 2.5 }}>
        <Stack
          component="ol"
          gap={1.25}
          sx={{ m: 0, pl: 2.5, '& li::marker': { color: 'primary.main', fontWeight: 600 } }}
        >
          {entry.steps.map((step, index) => (
            <Typography component="li" key={index + step} sx={{ pl: 0.5, lineHeight: 1.75 }}>
              {step}
            </Typography>
          ))}
        </Stack>
        {entry.tip && (
          <Alert severity="info" sx={{ mt: 2 }}>
            {entry.tip}
          </Alert>
        )}
        <Divider sx={{ my: 2 }} />
        <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1.5}>
          {entry.refs.map((ref) => (
            <Link
              key={ref}
              variant="body2"
              underline="hover"
              href={sources[ref][1]}
              target="_blank"
              rel="noopener noreferrer"
            >
              {sources[ref][0]} ↗
            </Link>
          ))}
          <Button sx={{ ml: 'auto' }} onClick={handleShareClick} startIcon={<LinkIcon size={17} />}>
            {t('复制条目链接')}
          </Button>
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}

export default function StructuresKav() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const category = categoryList.find((c) => c.id === params.get('category'))?.id ?? '';
  const topic = params.get('topic');
  const direct = entries.find((e) => e.id === topic);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [manual, setManual] = useState('');
  const search = useRef<HTMLInputElement>(null);

  const composing = useRef(false);
  const [limit, setLimit] = useState(30);
  const [draft, setDraft] = useState(query);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const results = useMemo(
    () => (direct ? [direct] : topic ? [] : findEntries(query, category)),
    [category, query, direct, topic],
  );
  const filter = useCallback(
    (q: string, group: string) => {
      window.clearTimeout(timer.current);
      setDraft(q);
      setLimit(30);
      if (search.current && search.current.getBoundingClientRect().bottom < 0)
        search.current.scrollIntoView({ block: 'center' });
      const next = new URLSearchParams();
      if (q) next.set('q', q);
      if (group) next.set('category', group);
      setParams(next, { replace: true, preventScrollReset: true });
      setExpanded(null);
      setManual('');
    },
    [setParams],
  );
  const updateSearch = useCallback(
    (value: string) => {
      setDraft(value);
      window.clearTimeout(timer.current);
      if (!composing.current) timer.current = window.setTimeout(() => filter(value, category), 160);
    },
    [category, filter],
  );
  const handleCategoryChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) =>
      filter(draft, e.target.value === 'all' ? '' : e.target.value),
    [filter, draft],
  );
  const handleClearClick = useCallback(() => {
    filter('', category);
    search.current?.focus();
  }, [category, filter]);
  const handleResetClick = useCallback(() => filter('', ''), [filter]);
  const handleToggle = useCallback((id: string) => {
    setExpanded((current) => (current === id ? null : id));
  }, []);
  const handleShare = useCallback(
    async (id: string) => {
      const path = kavPath + '?topic=' + encodeURIComponent(id);
      const url = new URL(window.location.href);
      url.search = '';
      if (pagesDeployment) url.hash = path;
      else {
        url.hash = '';
        url.pathname = kavPath;
        url.searchParams.set('topic', id);
      }
      try {
        await copyText(url.href);
        setManual('');
        setNotice(t('条目链接已复制'));
      } catch {
        setManual(url.href);
      }
    },
    [t],
  );
  const handleNoticeClose = useCallback(() => setNotice(''), []);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (composing.current || event.isComposing || event.ctrlKey || event.altKey || event.metaKey)
        return;
      if (event.key === 'Escape' && document.activeElement === search.current) handleClearClick();
      if (
        event.key === '/' &&
        !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      ) {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClearClick]);
  return (
    <Container component="main" maxWidth="lg" sx={{ py: { xs: 3, md: 5 } }}>
      <PageHeading
        title="Structures Kav 玩家指南"
        description="按操作、物品名或游戏里的英文提示搜索。展开问题查看步骤，按 / 快速搜索。"
        action={
          <Button
            href={workshop}
            target="_blank"
            rel="noopener noreferrer"
            variant="outlined"
            endIcon={<ArrowSquareOutIcon size={16} />}
          >
            Steam · 3461528683
          </Button>
        }
      />
      <Surface sx={{ p: { xs: 2, sm: 3 }, mb: 3 }}>
        <TextField
          inputRef={search}
          value={draft}
          onChange={(event) => updateSearch(event.target.value)}
          label={t('搜索指南')}
          placeholder={t('试试“拉不到材料”、Nanny 或 TCU')}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <MagnifyingGlassIcon size={20} />
                </InputAdornment>
              ),
              endAdornment: draft ? (
                <InputAdornment position="end">
                  <IconButton size="small" aria-label={t('清空搜索')} onClick={handleClearClick}>
                    <XIcon size={16} />
                  </IconButton>
                </InputAdornment>
              ) : undefined,
            },
            htmlInput: {
              maxLength: 100,
              onCompositionStart: () => {
                window.clearTimeout(timer.current);
                composing.current = true;
              },
              onCompositionEnd: () => {
                composing.current = false;
                updateSearch(search.current?.value ?? '');
              },
            },
          }}
        />
        <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1} mt={2}>
          {popular.map((word) => (
            <Chip
              key={word}
              label={word}
              variant={query === word ? 'filled' : 'outlined'}
              color={query === word ? 'primary' : 'default'}
              onClick={() => filter(word, '')}
            />
          ))}
        </Stack>
      </Surface>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: '230px minmax(0,1fr)' },
          gap: { xs: 2, md: 3 },
          alignItems: 'start',
        }}
      >
        <Box
          component="nav"
          aria-label={t('指南分类')}
          sx={{ position: { md: 'sticky' }, top: 24 }}
        >
          <Surface sx={{ display: { xs: 'none', md: 'block' } }}>
            <List>
              {shortcuts.map((option) => {
                const Icon = option.id ? icons[option.id as keyof typeof icons] : CubeIcon;
                return (
                  <ListItemButton
                    key={option.id}
                    selected={category === option.id && !topic}
                    onClick={() => filter(draft, option.id)}
                  >
                    <ListItemIcon
                      sx={{
                        minWidth: 34,
                        color: category === option.id ? 'primary.main' : 'text.secondary',
                      }}
                    >
                      <Icon size={20} weight="duotone" />
                    </ListItemIcon>
                    <ListItemText primary={t(option.label)} />
                    <Typography color="text.secondary" variant="body2">
                      {option.count}
                    </Typography>
                  </ListItemButton>
                );
              })}
            </List>
          </Surface>
          <TextField
            select
            sx={{ display: { md: 'none' } }}
            value={category || 'all'}
            label={t('指南分类')}
            onChange={handleCategoryChange}
          >
            {shortcuts.map((option) => (
              <MenuItem key={option.id} value={option.id || 'all'}>
                {t(option.label)} · {option.count}
              </MenuItem>
            ))}
          </TextField>
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" gap={1} alignItems="center" sx={{ mb: 1.5 }}>
            <Typography variant="h5" component="h2">
              {t(
                topic
                  ? '分享条目'
                  : query
                    ? '搜索结果'
                    : shortcuts.find((c) => c.id === category)!.label,
              )}
            </Typography>
            <Chip aria-live="polite" label={t('共 {{total}} 项', { total: results.length })} />
            {results.length > 0 && (topic || category || query) && (
              <Button sx={{ ml: 'auto' }} onClick={handleResetClick}>
                {t('查看全部')}
              </Button>
            )}
          </Stack>
          {manual && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              {t('请手动复制')}{' '}
              <Box component="code" sx={{ userSelect: 'all' }}>
                {manual}
              </Box>
            </Alert>
          )}
          <Surface>
            {results.slice(0, limit).map((entry) => (
              <GuideEntry
                key={entry.id}
                entry={entry}
                open={direct ? expanded !== entry.id : entry.id === expanded}
                onToggle={handleToggle}
                onShare={handleShare}
              />
            ))}
            {limit < results.length && (
              <Button fullWidth onClick={() => setLimit((n) => n + 30)}>
                {t('显示更多')}
              </Button>
            )}
            {!results.length && (
              <Empty
                title="未找到匹配结果"
                description="试试更短的关键词，或切换到全部分类。"
                action={
                  <Button variant="outlined" onClick={handleResetClick}>
                    {t('查看全部')}
                  </Button>
                }
              />
            )}
          </Surface>
          <Typography color="text.secondary" variant="body2" sx={{ mt: 2, lineHeight: 1.8 }}>
            Kav 是 S+ 的分支。条目中的按键按 PC 默认设置说明，S+
            资料供操作参考。若设备、能耗或范围与游戏不同，以所在地图的菜单为准。{' '}
            <Link href={changes} target="_blank" rel="noopener noreferrer">
              Kav 更新记录 ↗
            </Link>
          </Typography>
        </Box>
      </Box>
      <Snackbar
        open={!!notice}
        message={notice}
        autoHideDuration={2000}
        onClose={handleNoticeClose}
      />
    </Container>
  );
}
