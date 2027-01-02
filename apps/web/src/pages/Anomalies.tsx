import { useState, useEffect } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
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
  Typography,
} from '@mui/material';
import type { PlatformRequest } from '@ark-control/common';
import { request } from '@/api';
import { PageHeading, Surface } from '@/components';
import { useWorkspaceSelection } from '@/store/workspace-selection';
type Order = {
  id: string;
  scopeId: string;
  instanceId: string;
  steamId: string;
  createdAt: string;
  location?: { name: string; mapLabel: string; gamePort: number };
  status?: string;
  reason: string;
  platformOrder?: boolean;
  productName?: string;
  due?: number;
  request: PlatformRequest;
  counted?: boolean;
  strikes?: number;
  action?: string;
  error?: string;
  balance: number;
  platformBefore?: number;
  reviewedBy?: string;
  note?: string;
  reviewedAt?: string;
  actualQuantity?: number;
  settledAt?: string;
  settledBalance?: number;
};
type Result = { rows: Order[]; scopes: { id: string; name: string; editable: boolean }[] };
const endpoint = '/management/shop/anomalies';
const labels: Record<string, string> = {
  review: '待核实',
  due: '待结算',
  settled: '已结算',
  closed: '已处理',
  waived: '已免除',
  refunded: '已退回',
  record: '异常记录',
  delivery: '交付异常',
  legacy: '历史欠款',
  balance: '余额不一致',
  catalog: '商品或权限异常',
  'pending-order': '等待前序结算',
  'late-delivery': '延迟同步',
  insufficient: '余额不足',
  'invalid-input': '异常请求',
  interrupted: '遗留订单，交付结果未知',
  item: '逐件发放未完成',
  stack: '背包新增数量不符',
  journal: '已发放，订单文件转换失败',
  exception: '交付过程异常',
  class: '物品蓝图不可用',
  confirm: '确认数量和应扣金额',
  close: '标记已处理，不扣款',
  waive: '免除费用',
  refund: '确认未交付，退回预扣',
  delivered: '确认已交付',
  ban: '封禁',
  logout: '踢出',
};
const label = (s: string) => labels[s] ?? s;
const date = (v?: string | number) => (v ? new Date(v).toLocaleString() : '—');
const mapName = (o: Order) =>
  o.location
    ? [o.location.name, o.location.mapLabel, o.location.gamePort].filter(Boolean).join(' · ')
    : o.instanceId || '—';
const product = (o: Order) =>
  o.productName || o.request.product || o.request.rejectedInput?.product || label(o.reason);
const time = (o: Order) => date(o.request.occurredAt || o.createdAt);
export default function Anomalies() {
  const active = useWorkspaceSelection((s) => s.active);
  return active ? <Orders key={active.id} /> : null;
}
function Orders() {
  const [data, setData] = useState<Result>({ rows: [], scopes: [] }),
    [scope, select] = useState(''),
    [status, filter] = useState(''),
    [q, search] = useState(''),
    [map, choose] = useState(''),
    [reason, category] = useState(''),
    [page, paginate] = useState(0),
    [refresh, reload] = useState(0),
    [loading, load] = useState(true),
    [error, fail] = useState(''),
    [row, open] = useState<Order | null>(null);
  useEffect(() => {
    let live = true;
    request<Result>(endpoint + (scope ? '?scopeId=' + encodeURIComponent(scope) : ''))
      .then((v) => {
        if (live) setData(v);
      })
      .catch((e) => {
        if (live) fail(String(e));
      })
      .finally(() => {
        if (live) load(false);
      });
    return () => {
      live = false;
    };
  }, [scope, refresh]);
  const group = data.scopes.find((g) => g.id === scope) ?? data.scopes[0];
  function update() {
    load(true);
    fail('');
    paginate(0);
    reload((n) => n + 1);
  }
  const rows = data.rows.filter(
    (o) =>
      (!status || (o.status ?? 'record') === status) &&
      (!map || map === o.instanceId) &&
      (!reason || reason === o.reason) &&
      [o.id, o.steamId, o.request.player?.gameName, o.request.product, product(o)]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  return (
    <>
      <PageHeading
        title="异常订单"
        description="待核实订单不会自动扣款。待结算订单按时间先后整笔扣款，结清前暂停金币消费。"
        action={
          <Button variant="outlined" disabled={loading} onClick={update}>
            刷新
          </Button>
        }
      />
      <Surface>
        <Box
          sx={{
            display: 'grid',
            gap: 1.5,
            p: 2,
            gridTemplateColumns: { xs: '1fr', md: 'repeat(4,minmax(0,1fr)) 1.5fr' },
          }}
        >
          <TextField
            select
            label="互通组"
            value={group?.id ?? ''}
            disabled={loading}
            onChange={(e) => {
              select(e.target.value);
              setData({ ...data, rows: [] });
              choose('');
              category('');
              filter('');
              update();
            }}
          >
            {data.scopes.map((g) => (
              <MenuItem key={g.id} value={g.id}>
                {g.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label="地图"
            value={map}
            onChange={(e) => {
              choose(e.target.value);
              paginate(0);
            }}
          >
            <MenuItem value="">全部地图</MenuItem>
            {[
              ...new Map(
                data.rows.filter((o) => o.instanceId).map((o) => [o.instanceId, mapName(o)]),
              ),
            ].map(([id, name]) => (
              <MenuItem key={id} value={id}>
                {name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label="异常类型"
            value={reason}
            onChange={(e) => {
              category(e.target.value);
              paginate(0);
            }}
          >
            <MenuItem value="">全部类型</MenuItem>
            {[...new Set(data.rows.map((o) => o.reason))].map((s) => (
              <MenuItem key={s} value={s}>
                {label(s)}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label="处理状态"
            value={status}
            onChange={(e) => {
              filter(e.target.value);
              paginate(0);
            }}
          >
            <MenuItem value="">全部状态</MenuItem>
            {['review', 'due', 'record', 'settled', 'waived', 'closed', 'refunded'].map((s) => (
              <MenuItem key={s} value={s}>
                {label(s)} · {data.rows.filter((o) => (o.status ?? 'record') === s).length}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label="角色、SteamID、商品或订单号"
            value={q}
            onChange={(e) => {
              search(e.target.value);
              paginate(0);
            }}
          />
        </Box>
        {loading && <LinearProgress />}
        {error && <Alert severity="error">{error}</Alert>}
        <TableContainer>
          <Table sx={{ minWidth: 900 }}>
            <TableHead>
              <TableRow>
                {[
                  '发生时间',
                  '玩家',
                  '地图',
                  '商品 / 数量',
                  '金额',
                  '异常类型',
                  '状态',
                  '操作',
                ].map((s) => (
                  <TableCell key={s}>{s}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.slice(page * 20, page * 20 + 20).map((o) => (
                <TableRow key={o.id}>
                  <TableCell>{time(o)}</TableCell>
                  <TableCell>
                    {o.request.player?.gameName}
                    <Typography variant="body2" color="text.secondary">
                      {o.steamId}
                    </Typography>
                  </TableCell>
                  <TableCell>{mapName(o)}</TableCell>
                  <TableCell>
                    {product(o)} × {o.request.rejectedInput?.quantity ?? o.request.quantity}
                  </TableCell>
                  <TableCell>{o.due ?? o.request.amount}</TableCell>
                  <TableCell>{label(o.reason)}</TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color={
                        o.status === 'due' || o.status === 'review'
                          ? 'warning'
                          : o.status
                            ? 'success'
                            : 'default'
                      }
                      label={label(o.status ?? 'record')}
                    />
                  </TableCell>
                  <TableCell>
                    <Button onClick={() => open(o)}>详情</Button>
                  </TableCell>
                </TableRow>
              ))}
              {!loading && !rows.length && (
                <TableRow>
                  <TableCell align="center" colSpan={8}>
                    {group ? '暂无符合条件的异常订单' : '暂无可查看的互通组'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
        <TablePagination
          component="div"
          count={rows.length}
          rowsPerPage={20}
          rowsPerPageOptions={[20]}
          page={page}
          onPageChange={(_, n) => paginate(n)}
        />
      </Surface>
      {row && (
        <Details
          o={row}
          edit={!!group?.editable}
          close={(done) => {
            open(null);
            if (done) update();
          }}
        />
      )}
    </>
  );
}
function Details({ o, edit, close }: { o: Order; edit: boolean; close: (done: boolean) => void }) {
  const r = o.request,
    p = r.player;
  const [action, set] = useState(''),
    [amount, cost] = useState(''),
    [quantity, count] = useState(''),
    [note, memo] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const actions = !edit
    ? []
    : !o.status
      ? ['close']
      : o.status === 'due'
        ? ['waive']
        : o.status !== 'review'
          ? []
          : o.platformOrder
            ? ['refund', 'delivered']
            : r.kind === 'delivered-buy'
              ? ['confirm', 'close', 'waive']
              : ['close'];
  async function save() {
    wait(true);
    try {
      await request(endpoint + '/' + o.id, 'POST', {
        scopeId: o.scopeId,
        action,
        note,
        ...(action === 'confirm' ? { amount: Number(amount), quantity: Number(quantity) } : {}),
      });
      close(true);
    } catch (e) {
      fail(String(e));
      wait(false);
    }
  }
  return (
    <Dialog open fullWidth maxWidth="sm" onClose={() => !busy && close(false)}>
      <DialogTitle>
        {label(o.reason)} · {label(o.status ?? 'record')}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: 'auto 1fr',
              gap: 1,
              overflowWrap: 'anywhere',
            }}
          >
            {Object.entries({
              订单号: o.id,
              交易类型:
                (
                  {
                    buy: '购买',
                    sell: '回收',
                    kit: '礼包',
                    'delivered-buy': '即时购买',
                    'delivered-kit': '即时礼包',
                    'delivered-sell': '即时回收',
                  } as Record<string, string>
                )[r.kind] ?? r.kind,
              发布版本: r.publicationId,
              上报单价: r.quantity && r.amount ? r.amount / r.quantity : undefined,
              发生时间: time(o),
              平台收到: date(o.createdAt),
              地图: mapName(o),
              角色: p?.gameName,
              '角色 ID': p?.characterId,
              SteamID: o.steamId,
              部落: [p?.tribeName, p?.tribeId].filter(Boolean).join(' · '),
              商品: product(o),
              商品编号: r.product,
              下单数量: r.rejectedInput?.quantity ?? r.quantity,
              已核实数量: o.actualQuantity ?? (o.status === 'review' ? '未知' : undefined),
              订单金额: r.amount,
              结算状态: label(o.status ?? 'record'),
              核定金额: o.due,
              上报余额变化: r.before !== undefined ? r.before + ' → ' + r.after : undefined,
              平台余额: o.balance,
              平台原余额: o.platformBefore,
              异常原因: o.error && label(o.error),
              计入处罚: o.counted ? '是' : '否',
              累计次数: o.strikes,
              处罚: o.action && label(o.action),
              IP: p?.ip,
              设备: p?.machineId,
              MAC: p?.mac,
              处理人: o.reviewedBy,
              处理时间: o.reviewedAt && date(o.reviewedAt),
              备注: o.note,
              销账时间: o.settledAt && date(o.settledAt),
              销账后余额: o.settledBalance,
            })
              .filter(([, v]) => v !== undefined && v !== '')
              .map(([k, v]) => (
                <Box key={k} sx={{ display: 'contents' }}>
                  <Typography color="text.secondary">{k}</Typography>
                  <Typography>{v}</Typography>
                </Box>
              ))}
          </Box>
          {!!actions.length && (
            <>
              <TextField
                select
                label="处理方式"
                value={action}
                onChange={(e) => set(e.target.value)}
              >
                {actions.map((a) => (
                  <MenuItem key={a} value={a}>
                    {label(a)}
                  </MenuItem>
                ))}
              </TextField>
              {action === 'confirm' && (
                <>
                  <Alert severity="warning">
                    余额足够时将立即扣款，否则进入待结算队列。请先核实实际发货情况。
                  </Alert>
                  <TextField
                    label="实际发放数量"
                    type="number"
                    value={quantity}
                    onChange={(e) => count(e.target.value)}
                  />
                  <TextField
                    label="确认应扣金币"
                    type="number"
                    value={amount}
                    onChange={(e) => cost(e.target.value)}
                  />
                </>
              )}
              <TextField
                label="处理依据（必填）"
                multiline
                value={note}
                onChange={(e) => memo(e.target.value)}
              />
            </>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={() => close(false)}>
          关闭
        </Button>
        {!!action && (
          <Button
            variant="contained"
            disabled={
              busy ||
              !note.trim() ||
              (action === 'confirm' && (!Number(quantity) || !Number(amount)))
            }
            onClick={save}
          >
            确认{label(action)}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
