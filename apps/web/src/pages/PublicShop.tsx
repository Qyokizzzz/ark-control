import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { Pagination, Snackbar } from '@mui/material';
import {
  StorefrontIcon,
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
  CaretDownIcon,
  CheckIcon,
} from '@phosphor-icons/react';
import type { ApiEnvelope, PublicShop, PublicProduct } from '@ark-control/common';
import { apiBase } from '@/deployment';
import { copyText } from '@/components/common';
import './PublicShop.css';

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

function Product({
  item,
  label,
  command,
  onCopy,
}: {
  item: PublicProduct;
  label: string;
  command: string;
  onCopy: (value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState('1');
  const [copied, setCopied] = useState('');
  const quantity = Math.min(item.maxQuantity, Math.max(1, Number(value) || 1));
  const Icon = Object.hasOwn(icons, item.resourceType) ? icons[item.resourceType]! : PackageIcon;
  // A shared number can resolve to a higher public price for a player without this offer.
  const product = item.restricted ? item.key : (item.number ?? item.key);
  const instruction = [command, product, quantity].join(' ');
  const name = item.description.startsWith(label + '-')
    ? item.description.slice(label.length + 1)
    : item.description;
  const parts = name.split(
    /-(?:Creature|Resource|Structure|Weapon|Armor|Blueprint|Consumable|Saddle|Unlock|Meat|Egg|Kibble|Seed|Ammo)-/,
  );
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <li className="ps-row">
      <div className="ps-product">
        <div className={'ps-icon ps-' + item.resourceType.replace(/[^a-zA-Z0-9_-]/g, '')}>
          <Icon size={24} weight="duotone" />
        </div>
        <div>
          <div className="ps-title">
            <strong>{parts[0]}</strong>
            {item.restricted && <span>VIP</span>}
          </div>
          <div className="ps-meta">
            {item.number !== null ? '#' + item.number : item.key} · {label}
            {parts[1] && ' · ' + parts[1]}
            {item.minLevel > 1 && ' · ≥ Lv.' + item.minLevel}
            {item.maxLevel < 999 && ' · ≤ Lv.' + item.maxLevel}
          </div>
        </div>
      </div>
      <div className="ps-price">
        <CoinsIcon weight="duotone" size={19} />
        {money.format(item.price * quantity)}
      </div>
      <div className="ps-step" title={item.maxQuantity === 1 ? '该商品每次限购一份' : '购买份数'}>
        <button
          aria-label="减少数量"
          disabled={quantity <= 1}
          onClick={() => setValue(String(quantity - 1))}
        >
          <MinusIcon />
        </button>
        <input
          aria-label="购买数量"
          inputMode="numeric"
          disabled={item.maxQuantity === 1}
          value={value}
          onFocus={(e) => e.target.select()}
          onBlur={() => setValue(String(quantity))}
          onChange={(e) => {
            const n = e.target.value;
            if (/^\d*$/.test(n))
              setValue(n === '' ? '' : String(Math.min(item.maxQuantity, Number(n))));
          }}
        />
        <button
          aria-label="增加数量"
          disabled={quantity >= item.maxQuantity}
          onClick={() => setValue(String(quantity + 1))}
        >
          <PlusIcon />
        </button>
      </div>
      <button
        className="ps-copy"
        title={instruction}
        onClick={async () => {
          if (await onCopy(instruction)) setCopied(instruction);
        }}
      >
        {copied === instruction ? (
          <>
            <CheckIcon />
            已复制
          </>
        ) : (
          <>
            <CopyIcon />
            复制指令
          </>
        )}
      </button>
    </li>
  );
}

function useFilters() {
  const [type, setType] = useState('');
  const [query, setQuery] = useState('');
  return { type, setType, query, setQuery };
}
type ViewProps = { personal: boolean; filters: ReturnType<typeof useFilters> };

function Catalog({ shop, personal, filters }: { shop: PublicShop } & ViewProps) {
  const { query, setQuery, setType } = filters;
  const type = shop.resourceTypes.some((t) => t.resourceType === filters.type) ? filters.type : '';
  const [showOffers, setShowOffers] = useState(false);
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState('');
  const [manual, setManual] = useState('');
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return shop.items.filter(
      (i) =>
        (personal || shop.previewVip || showOffers || !i.restricted) &&
        (!type || type === i.resourceType) &&
        (!term ||
          i.description.toLowerCase().includes(term) ||
          i.key.toLowerCase().includes(term) ||
          (i.number !== null && String(i.number) === term)),
    );
  }, [shop, personal, showOffers, type, query]);
  const labels = new Map(shop.resourceTypes.map((t) => [t.resourceType, t.description]));
  async function copy(text: string) {
    try {
      await copyText(text);
      setManual('');
      setNotice('已复制  ' + text);
      return true;
    } catch {
      setManual(text);
      return false;
    }
  }
  return (
    <>
      <div className="ps-tools">
        <label className="ps-field ps-select">
          <select
            aria-label="商品种类"
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPage(1);
            }}
          >
            <option value="">全部种类</option>
            {shop.resourceTypes.map((t) => (
              <option key={t.resourceType} value={t.resourceType}>
                {t.description}
              </option>
            ))}
          </select>
          <CaretDownIcon />
        </label>
        <label className="ps-field ps-search">
          <MagnifyingGlassIcon size={20} />
          <input
            type="search"
            aria-label="搜索商品"
            placeholder="搜索名称、编号或 Key"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
          />
        </label>
        {!personal && shop.vipLevels.length > 0 && (
          <label className="ps-field ps-select ps-tier">
            <select
              aria-label="VIP 等级"
              value={shop.previewVip ?? ''}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                if (e.target.value) next.set('vip', e.target.value);
                else next.delete('vip');
                setParams(next, { replace: true });
              }}
            >
              <option value="">普通玩家</option>
              {shop.vipLevels.map((v) => (
                <option key={v} value={v}>
                  {v.toUpperCase()}
                </option>
              ))}
            </select>
            <CaretDownIcon />
          </label>
        )}
        {!personal && !shop.previewVip && shop.vipLevels.length > 0 && (
          <label className="ps-vip">
            <input
              type="checkbox"
              checked={showOffers}
              onChange={(e) => {
                setShowOffers(e.target.checked);
                setPage(1);
              }}
            />
            显示全部报价
          </label>
        )}
        <span className="ps-count">
          共 <b>{rows.length}</b> 项
        </span>
      </div>
      {manual && (
        <div role="alert" className="ps-message">
          请手动复制 <code>{manual}</code>
        </div>
      )}
      <section className="ps-list">
        <div className="ps-head">
          <span>商品</span>
          <span>合计 · 金币</span>
          <span>数量 / 份</span>
          <span>游戏指令</span>
        </div>
        <ul>
          {rows.slice((page - 1) * pageSize, page * pageSize).map((i) => (
            <Product
              key={i.key}
              item={i}
              label={labels.get(i.resourceType) ?? i.resourceType}
              command={shop.command}
              onCopy={copy}
            />
          ))}
        </ul>
        {!rows.length && <div className="ps-message">没有符合条件的商品</div>}
      </section>
      {rows.length > pageSize && (
        <Pagination
          className="ps-pages"
          count={Math.ceil(rows.length / pageSize)}
          page={page}
          siblingCount={0}
          onChange={(_, n) => {
            setPage(n);
            window.scrollTo(0, 0);
          }}
        />
      )}
      <Snackbar
        autoHideDuration={2200}
        open={!!notice}
        onClose={() => setNotice('')}
        message={notice}
      />
    </>
  );
}

function PublicView({ url, personal, filters }: { url: string } & ViewProps) {
  const [shop, setShop] = useState<PublicShop>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(async (response) => {
        const body = (await response.json()) as ApiEnvelope<PublicShop>;
        if (controller.signal.aborted) return;
        if (!response.ok || body.code !== 'OK') setError(body.message || '商店暂时不可用。');
        else setShop(body.data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('暂时无法加载商店，请检查网络连接。');
      });
    return () => controller.abort();
  }, [url, retry]);
  if (error)
    return (
      <div role="alert" className="ps-message">
        {error}{' '}
        <button
          className="ps-copy"
          onClick={() => {
            setError('');
            setRetry((n) => n + 1);
          }}
        >
          重试
        </button>
      </div>
    );
  return shop ? (
    <Catalog shop={shop} personal={personal} filters={filters} />
  ) : (
    <div role="status" className="ps-message">
      正在加载商品…
    </div>
  );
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
  const url =
    apiBase + '/shop-public/' + encodeURIComponent(groupId) + (query.size ? '?' + query : '');
  return (
    <main className="ps">
      <div className="ps-wrap">
        <header>
          <div className="ps-brand">
            <StorefrontIcon weight="duotone" size={24} />
            方舟商店 <span>/</span> {groupId}
          </div>
          <h1>商品目录</h1>
          <p>
            {personal
              ? '已按玩家权限显示每组最低价。'
              : query.has('vip')
                ? '正在预览该等级的最低价，游戏内仍需对应 VIP 权限。'
                : '按份购买，实际价格以游戏内结算为准。'}
            复制指令后，粘贴到游戏聊天框发送。
          </p>
        </header>
        <PublicView key={url} url={url} personal={personal} filters={filters} />
      </div>
    </main>
  );
}
