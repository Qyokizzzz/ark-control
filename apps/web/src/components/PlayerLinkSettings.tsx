import { useEffect, useState } from 'react';
import {
  Alert,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Autocomplete,
  Box,
  Button,
  Chip,
  Divider,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { Link } from 'react-router';
import {
  adminPlayerCommandKinds,
  checkInReward,
  coinDoubleSettingsSchema,
  coinRobSettingsSchema,
  courierSettingsSchema,
  courierTrophies,
  defaultPlayerCommandAliases,
  playerCommandName,
  defaultPlayerSuicideSettings,
  gamePlayerCommandKinds,
  maxCoinBalance,
  playerCommandAliasesSchema,
  ordinaryPlayerCommandKinds,
  playerLinkSettingsSchema,
  playerSuicideMaxPrice,
} from '@ark-control/common';
import type {
  PlayerLinkSettings as LinkSettings,
  PlayerLinkSummary,
  PlayerLinkView,
  PlayerCommandKind,
  CourierSettings,
} from '@ark-control/common';
import { request } from '@/api';
import { useUiStore } from '@/store';
import ConfirmDialog from './ConfirmDialog';
import LotteryPrizeEditor from './LotteryPrizeEditor';
import ProbabilityTiers from './ProbabilityTiers';
import Surface from './Surface';
import { formatDate } from './common';

const title = (player: PlayerLinkSummary) =>
  player.nickname ? `${player.nickname} · ${player.steamId}` : player.steamId;
const coinInput = { min: 0, max: 100000000, step: 1 };
const commandLabels: Record<PlayerCommandKind, string> = {
  bind: '绑定 Steam',
  direct: '直连',
  welcome: '新手礼包',
  'check-in': '打卡',
  lottery: '抽奖',
  profile: '我的信息',
  logout: '下线',
  'red-packet-claim': '抢红包',
  'coin-rob': '抢钱',
  'coin-double': '金币翻倍',
  'coin-transfer': '转账',
  lookup: '查询资料',
  coins: '发放金币',
  vip: '发放 VIP',
  'red-packet-send': '发红包',
};
const gameKinds = new Set<PlayerCommandKind>(gamePlayerCommandKinds);
const commandSections = [
  { title: '普通用户指令', kinds: ordinaryPlayerCommandKinds },
  { title: '管理员指令', kinds: adminPlayerCommandKinds },
];

function CourierEditor({
  value,
  disabled,
  onChange,
}: {
  value: CourierSettings;
  disabled: boolean;
  onChange: (next: CourierSettings) => void;
}) {
  const percent = value.mode === 'percent';
  const amount = percent ? 'percent' : 'fixed';
  const limit = percent ? 100 : coinInput.max;
  const overlap = value.blacklist.some((id) => value.whitelist.includes(id));
  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="subtitle1">寄快递</Typography>
        <Typography color="text.secondary" variant="body2">
          仅对当前互通组生效。寄件人支付手续费，名单不影响查件和取件。
        </Typography>
      </Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          select
          fullWidth
          disabled={disabled}
          label="计费方式"
          value={value.mode}
          onChange={(e) => onChange({ ...value, mode: e.target.value as CourierSettings['mode'] })}
        >
          <MenuItem value="percent">按商品价值比例</MenuItem>
          <MenuItem value="fixed">每单固定金币</MenuItem>
        </TextField>
        <TextField
          fullWidth
          disabled={disabled}
          type="number"
          label={percent ? '手续费（%）' : '每单手续费（金币）'}
          value={value[amount]}
          slotProps={{ htmlInput: { min: 0, max: limit, step: 1 } }}
          error={!Number.isInteger(value[amount]) || value[amount] < 0 || value[amount] > limit}
          onChange={(e) => onChange({ ...value, [amount]: Number(e.target.value) })}
          helperText={
            percent
              ? '0–100 的整数。按可购最低单价 × 数量计费，整单向上取整。'
              : '每单只收一次，填 0 免费。'
          }
        />
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        {(['whitelist', 'blacklist'] as const).map((k) => {
          const invalid = value[k].some((id) => !/^765\d{14}$/.test(id)) || value[k].length > 1000;
          return (
            <TextField
              key={k}
              fullWidth
              multiline
              minRows={3}
              maxRows={7}
              disabled={disabled}
              label={k === 'whitelist' ? '白名单 · 免费寄件' : '黑名单 · 禁止寄件'}
              defaultValue={value[k].join('\n')}
              error={invalid}
              helperText={
                invalid
                  ? '请填写 17 位 SteamID，最多 1000 个。'
                  : '填写 SteamID，可用换行、空格或逗号分隔。'
              }
              onChange={(e) =>
                onChange({ ...value, [k]: e.target.value.split(/[\s,，]+/).filter(Boolean) })
              }
            />
          );
        })}
      </Stack>
      {overlap && <Alert severity="warning">名单有重复，重叠的玩家将被禁止寄件。</Alert>}
      <Accordion disableGutters>
        <AccordionSummary>游戏内用法与可寄战利品（{courierTrophies.length} 种）</AccordionSummary>
        <AccordionDetails>
          <Stack spacing={1}>
            <Typography variant="body2">
              /寄快递 元素 100 · /寄快递 碎片 1000 · /寄快递 战利品 沙漠泰坦 1
            </Typography>
            <Typography variant="body2" color="text.secondary">
              战利品使用下列名称，按件寄送。比例收费时需有对应的可购单品。
            </Typography>
            <Stack direction="row" flexWrap="wrap" gap={1}>
              {courierTrophies.map((t) => (
                <Chip key={t.id} label={t.alias} size="small" />
              ))}
            </Stack>
          </Stack>
        </AccordionDetails>
      </Accordion>
    </Stack>
  );
}

function LinkEditor({
  value,
  busy,
  onChange,
  onSave,
}: {
  value: PlayerLinkView & { settings: LinkSettings };
  busy: boolean;
  onChange: (settings: LinkSettings) => void;
  onSave: (settings: LinkSettings) => Promise<void>;
}) {
  const { canConfigure, groups, settings, checkInTiers = [] } = value;
  const cooldownField = (key: 'coinRob' | 'coinDouble') => (
    <TextField
      fullWidth
      type="number"
      label={(key === 'coinRob' ? '抢钱' : '金币翻倍') + '冷却（分钟）'}
      disabled={!canEdit}
      value={settings[key].cooldownMinutes ?? 0}
      onChange={(e) =>
        onChange({
          ...settings,
          [key]: { ...settings[key], cooldownMinutes: Number(e.target.value) },
        })
      }
      slotProps={{ htmlInput: { min: 0, max: 525600, step: 1 } }}
      helperText="填 0 不限制。按玩家独立计时，输赢均计入冷却。"
    />
  );
  const canEdit = canConfigure && !busy;
  const result = playerLinkSettingsSchema.safeParse(settings);
  const settingsValid = result.success;
  const suicideIssue = result.error?.issues.find(
    ({ path }) => path[0] === 'suicide' && path[1] === 'aliases',
  );
  const parsedAliases = playerCommandAliasesSchema.safeParse(settings.aliases);
  const activeGroup = groups.some((group) => group.id === settings.groupId);
  const groupMissing = !!settings.groupId && !activeGroup && canConfigure;

  return (
    <Surface sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack spacing={2}>
        <Typography variant="h4">群与奖励</Typography>
        {canConfigure ? (
          <TextField
            select
            label="已接入 QQ 群"
            disabled={!canEdit}
            value={activeGroup ? settings.groupId : ''}
            onChange={(event) => onChange({ ...settings, groupId: event.target.value })}
            error={groupMissing}
            helperText={
              groupMissing ? '原 QQ 群已移除，请重新选择。' : '每个 QQ 群对应一个互通组或独立服。'
            }
          >
            {groups.length ? (
              groups.map((group) => (
                <MenuItem key={group.id} value={group.id}>
                  {group.name} · {group.groupNumber}
                </MenuItem>
              ))
            ) : (
              <MenuItem value="" disabled>
                暂无已接入的 QQ 群
              </MenuItem>
            )}
          </TextField>
        ) : (
          <Typography variant="body2" color="text.secondary">
            {settings.groupId
              ? '已配置 QQ 群。群和奖励由服主维护。'
              : '此机器人尚未配置该服的群指令。'}
          </Typography>
        )}
        {!groups.length && canConfigure && (
          <Button component={Link} to="/bots" sx={{ alignSelf: 'start' }}>
            前往 QQ 机器人绑定群
          </Button>
        )}
        <TextField
          type="number"
          label="新手礼包金币"
          disabled={!canEdit}
          value={settings.welcomeCoins}
          onChange={(event) => onChange({ ...settings, welcomeCoins: Number(event.target.value) })}
          slotProps={{ htmlInput: coinInput }}
          helperText="每名玩家领取一次，填 0 关闭。"
        />
        <Divider />
        <Typography variant="subtitle1">打卡奖励</Typography>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
          <TextField
            fullWidth
            select
            label="打卡金币来源"
            disabled={!canEdit}
            value={settings.checkInSource}
            onChange={(event) =>
              onChange({
                ...settings,
                checkInSource: event.target.value as LinkSettings['checkInSource'],
              })
            }
          >
            <MenuItem value="shop">跟随商店 VIP 回馈</MenuItem>
            <MenuItem value="fixed">固定金币</MenuItem>
          </TextField>
          {settings.checkInSource === 'shop' && (
            <TextField
              fullWidth
              type="number"
              label="打卡金币倍率"
              disabled={!canEdit}
              value={settings.checkInMultiplier}
              onChange={(event) =>
                onChange({ ...settings, checkInMultiplier: Number(event.target.value) })
              }
              slotProps={{ htmlInput: { min: 0, max: 1000000, step: 'any' } }}
              helperText="按当前等级的 Amount 乘以倍率，向下取整。填 0 关闭。"
            />
          )}
          <TextField
            fullWidth
            type="number"
            label="打卡间隔（分钟）"
            disabled={!canEdit}
            value={settings.checkInIntervalMinutes}
            onChange={(event) =>
              onChange({ ...settings, checkInIntervalMinutes: Number(event.target.value) })
            }
            slotProps={{ htmlInput: { min: 0, max: 525600, step: 1 } }}
            helperText="填 0 按北京时间零点重置，正数从上次成功领取时起算。"
          />
        </Stack>
        <Accordion disableGutters defaultExpanded>
          <AccordionSummary expandIcon={<span>⌄</span>}>
            各等级打卡奖励 ·{' '}
            {settings.checkInSource === 'fixed'
              ? '固定 CheckIn'
              : 'Amount × ' + settings.checkInMultiplier}
            （已发布商店）
          </AccordionSummary>
          <AccordionDetails>
            {!checkInTiers.length ? (
              <Alert severity="warning">
                尚无已发布的 VIP 配置，请在商店管理中配置 General.Permissions 并发布。
              </Alert>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary">
                  固定金币直接读取各等级 CheckIn，不乘倍率。未配置对应字段或金额为 0 时不发放。
                </Typography>
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        {['等级', 'Amount', 'CheckIn', '打卡实发'].map((label, i) => (
                          <TableCell key={label} align={i ? 'right' : 'left'}>
                            {label}
                          </TableCell>
                        ))}
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {checkInTiers.map((tier) => {
                        const amount = checkInReward(
                          tier,
                          settings.checkInSource,
                          settings.checkInMultiplier,
                        );
                        return (
                          <TableRow key={tier.name}>
                            <TableCell>{tier.name}</TableCell>
                            <TableCell align="right">
                              {tier.Amount?.toLocaleString() ?? '—'}
                            </TableCell>
                            <TableCell align="right">
                              {tier.CheckIn?.toLocaleString() ?? '—'}
                            </TableCell>
                            <TableCell
                              align="right"
                              sx={{
                                fontWeight: 600,
                                color: amount ? 'primary.main' : 'text.secondary',
                              }}
                            >
                              {amount === null ? '未配置' : amount.toLocaleString()}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              </>
            )}
          </AccordionDetails>
        </Accordion>
        <Divider />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField
            fullWidth
            type="number"
            label="抽奖间隔（分钟）"
            disabled={!canEdit}
            value={settings.lotteryIntervalMinutes}
            onChange={(event) =>
              onChange({ ...settings, lotteryIntervalMinutes: Number(event.target.value) })
            }
            slotProps={{ htmlInput: { min: 1, max: 525600, step: 1 } }}
            helperText="从上次完成抽奖时开始计算，游戏与 QQ 共用。"
          />
          <TextField
            fullWidth
            type="number"
            label="每次抽奖消耗金币"
            disabled={!canEdit}
            value={settings.lotteryCostCoins}
            onChange={(event) =>
              onChange({ ...settings, lotteryCostCoins: Number(event.target.value) })
            }
            slotProps={{ htmlInput: coinInput }}
            helperText="填 0 免费。"
          />
        </Stack>
        <LotteryPrizeEditor
          prizes={settings.lottery}
          canConfigure={canConfigure}
          disabled={!canEdit}
          onChange={(lottery) => onChange({ ...settings, lottery })}
        />
        <Divider />
        <Typography variant="subtitle1">金币活动</Typography>
        <FormControlLabel
          label="启用抢钱"
          control={
            <Switch
              disabled={!canEdit}
              checked={settings.coinRob.enabled}
              onChange={(_, enabled) =>
                onChange({ ...settings, coinRob: { ...settings.coinRob, enabled } })
              }
            />
          }
        />
        {settings.coinRob.enabled && (
          <>
            {cooldownField('coinRob')}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                fullWidth
                type="number"
                label="抢钱成功率（%）"
                disabled={!canEdit}
                value={settings.coinRob.successRate}
                onChange={(event) =>
                  onChange({
                    ...settings,
                    coinRob: { ...settings.coinRob, successRate: Number(event.target.value) },
                  })
                }
                slotProps={{ htmlInput: { min: 0, max: 100, step: 0.01 } }}
              />
              <TextField
                fullWidth
                type="number"
                label="失败赔付金币"
                disabled={!canEdit}
                value={settings.coinRob.failureCoins}
                onChange={(event) =>
                  onChange({
                    ...settings,
                    coinRob: { ...settings.coinRob, failureCoins: Number(event.target.value) },
                  })
                }
                slotProps={{ htmlInput: coinInput }}
              />
            </Stack>
            <ProbabilityTiers
              items={settings.coinRob.tiers}
              valueLabel="收益率（%）"
              probabilityLabel="成功后的概率（%）"
              unit="%"
              minValue={0.01}
              maxValue={100}
              disabled={!canEdit}
              error={
                result.error?.issues.find(
                  ({ path }) => path[0] === 'coinRob' && path[1] === 'tiers',
                )?.message
              }
              onChange={(tiers) =>
                onChange({ ...settings, coinRob: { ...settings.coinRob, tiers } })
              }
            />
          </>
        )}
        <FormControlLabel
          label="启用金币翻倍"
          control={
            <Switch
              disabled={!canEdit}
              checked={settings.coinDouble.enabled}
              onChange={(_, enabled) =>
                onChange({ ...settings, coinDouble: { ...settings.coinDouble, enabled } })
              }
            />
          }
        />
        {settings.coinDouble.enabled && cooldownField('coinDouble')}
        {settings.coinDouble.enabled && (
          <ProbabilityTiers
            items={settings.coinDouble.tiers}
            valueLabel="翻倍倍率（倍）"
            probabilityLabel="成功率（%）"
            unit=" 倍"
            minValue={1.01}
            maxValue={maxCoinBalance}
            disabled={!canEdit}
            showFailure
            error={
              result.error?.issues.find(
                ({ path }) => path[0] === 'coinDouble' && path[1] === 'tiers',
              )?.message
            }
            onChange={(tiers) =>
              onChange({ ...settings, coinDouble: { ...settings.coinDouble, tiers } })
            }
          />
        )}
        <Divider />
        <Typography variant="subtitle1">指令设置</Typography>
        {canConfigure && (
          <Typography variant="body2" color="text.secondary">
            输入指令名称，按回车添加，可设置多个别名。设置和群聊中直接填写名称，例如「打卡」，游戏内输入「/打卡」。
          </Typography>
        )}
        {commandSections.map(({ title, kinds }) => (
          <Box key={title} component="section" aria-label={title}>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>
              {title}
            </Typography>
            <Box
              sx={{
                display: 'grid',
                gap: 2,
                gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
              }}
            >
              {kinds.map((kind) => {
                const issue = parsedAliases.error?.issues.find(({ path }) => path[0] === kind);
                return (
                  <Autocomplete
                    key={kind}
                    multiple
                    freeSolo
                    autoSelect
                    options={[] as string[]}
                    size="small"
                    disabled={!canEdit}
                    value={settings.aliases[kind]}
                    onChange={(_event, aliases) =>
                      onChange({
                        ...settings,
                        aliases: {
                          ...settings.aliases,
                          [kind]: aliases.map(playerCommandName),
                        },
                      })
                    }
                    renderInput={(params) => (
                      <TextField
                        {...params}
                        label={`${commandLabels[kind]}（${gameKinds.has(kind) ? '游戏 / QQ' : 'QQ'}）`}
                        error={Boolean(issue)}
                        helperText={issue?.message}
                      />
                    )}
                  />
                );
              })}
            </Box>
          </Box>
        ))}
        <Divider />
        <CourierEditor
          key={settings.revision}
          value={settings.courier}
          disabled={!canEdit}
          onChange={(courier) => onChange({ ...settings, courier })}
        />
        <Divider />
        <Typography variant="subtitle1">自杀指令</Typography>
        <FormControlLabel
          label="启用游戏内自杀"
          control={
            <Switch
              disabled={!canEdit}
              checked={settings.suicide.enabled}
              onChange={(_, enabled) =>
                onChange({ ...settings, suicide: { ...settings.suicide, enabled } })
              }
            />
          }
        />
        <Autocomplete
          multiple
          freeSolo
          autoSelect
          options={[] as string[]}
          size="small"
          disabled={!canEdit}
          value={settings.suicide.aliases}
          onChange={(_, aliases) =>
            onChange({
              ...settings,
              suicide: { ...settings.suicide, aliases: aliases.map(playerCommandName) },
            })
          }
          renderInput={(params) => (
            <TextField
              {...params}
              label="自杀别名（游戏）"
              error={!!suicideIssue}
              helperText={suicideIssue?.message}
            />
          )}
        />
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
          {(
            [
              ['normal', '普通状态金币'],
              ['handcuffed', '手铐状态金币'],
              ['noglin', '诺格林控制金币'],
            ] as const
          ).map(([key, label]) => (
            <TextField
              key={key}
              fullWidth
              label={label}
              type="number"
              disabled={!canEdit}
              value={settings.suicide.prices[key]}
              onChange={(event) =>
                onChange({
                  ...settings,
                  suicide: {
                    ...settings.suicide,
                    prices: { ...settings.suicide.prices, [key]: Number(event.target.value) },
                  },
                })
              }
              slotProps={{ htmlInput: { min: 0, max: playerSuicideMaxPrice, step: 1 } }}
            />
          ))}
        </Stack>
        <Typography variant="body2" color="text.secondary">
          同时符合多个状态时收最高价。收费从平台金币余额扣除，三个价格填 0 时免费。
        </Typography>
        <FormControlLabel
          label="限制自杀权限"
          control={
            <Switch
              disabled={!canEdit}
              checked={settings.suicide.requirePermission}
              onChange={(_, requirePermission) =>
                onChange({ ...settings, suicide: { ...settings.suicide, requirePermission } })
              }
            />
          }
        />
        {settings.suicide.requirePermission && (
          <Typography variant="body2" color="text.secondary">
            需加载 Permissions 插件，权限节点为 ImprovedCommands.Suicide。
          </Typography>
        )}
        {canConfigure && (
          <>
            <Divider />
            <Typography variant="body2" color="text.secondary">
              管理员指令由 QQ 群主或群管理员使用，无需绑定 SteamID。
            </Typography>
            <Button
              variant="contained"
              disabled={!canEdit || !settingsValid || !activeGroup}
              onClick={() => void onSave(settings)}
              sx={{ alignSelf: 'start' }}
            >
              {busy ? '保存中…' : '保存配置'}
            </Button>
          </>
        )}
      </Stack>
    </Surface>
  );
}

export default function PlayerLinkSettings({ scopeId, botId }: { scopeId: string; botId: string }) {
  const [view, setView] = useState<PlayerLinkView | null>(null);
  const [draft, setDraft] = useState<LinkSettings | null>(null);
  const [unlinking, setUnlinking] = useState<PlayerLinkSummary | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const notify = useUiStore((state) => state.notify);
  const query = new URLSearchParams({ scopeId }).toString();
  const business = `/bots/${encodeURIComponent(botId)}/group-commands`;
  useEffect(() => {
    let active = true;
    void request<PlayerLinkView>(`${business}/settings?${query}`).then(
      (data) => {
        if (!active) return;
        setView(data);
        setDraft(
          data.settings
            ? {
                ...data.settings,
                courier: courierSettingsSchema.parse(data.settings.courier),
                suicide: data.settings.suicide ?? structuredClone(defaultPlayerSuicideSettings),
              }
            : {
                scopeId,
                revision: data.revision,
                groupId: '',
                welcomeCoins: 0,
                checkInCoins: 0,
                checkInSource: 'shop',
                checkInMultiplier: 1,
                checkInIntervalMinutes: 0,
                lotteryIntervalMinutes: 1440,
                lotteryCostCoins: 0,
                lottery: [],
                coinRob: coinRobSettingsSchema.parse(undefined),
                coinDouble: coinDoubleSettingsSchema.parse(undefined),
                aliases: defaultPlayerCommandAliases,
                courier: courierSettingsSchema.parse(undefined),
                suicide: structuredClone(defaultPlayerSuicideSettings),
              },
        );
      },
      (failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : '无法加载群指令配置。');
      },
    );
    return () => {
      active = false;
    };
  }, [business, query, scopeId]);

  if (!view || !draft) return error ? <Alert severity="error">{error}</Alert> : <LinearProgress />;
  const save = async (settings: LinkSettings) => {
    setBusy(true);
    setError('');
    try {
      const saved = await request<LinkSettings>(`${business}/settings`, 'PUT', settings);
      setDraft(saved);
      setView(
        (current) =>
          current && { ...current, settings: saved, otherBot: false, revision: saved.revision },
      );
      notify('群指令配置已保存。');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败。');
    } finally {
      setBusy(false);
    }
  };
  const unlink = async () => {
    if (!unlinking) return;
    const steamId = unlinking.steamId;
    const result = await request<{ previousRevision: number; revision: number }>(
      `${business}/links/${encodeURIComponent(steamId)}?${query}`,
      'DELETE',
    );
    const drop = (settings: LinkSettings) => ({
      ...settings,
      revision: settings.revision === result.previousRevision ? result.revision : settings.revision,
    });
    setDraft((current) => current && drop(current));
    setView(
      (current) =>
        current && {
          ...current,
          links: current.links.filter((link) => link.steamId !== steamId),
          settings: current.settings && drop(current.settings),
        },
    );
    notify('已解除 QQ 绑定。');
  };

  const activeAliases = view.settings?.aliases ?? defaultPlayerCommandAliases;
  return (
    <Stack spacing={2}>
      {error && <Alert severity="error">{error}</Alert>}
      {view.otherBot && (
        <Alert severity="info">
          {view.canConfigure
            ? '此服当前使用另一机器人。保存后将改用当前机器人。'
            : '此服的群指令由另一机器人提供。'}
        </Alert>
      )}
      <LinkEditor
        value={{ ...view, settings: draft }}
        busy={busy}
        onChange={setDraft}
        onSave={save}
      />
      <Surface sx={{ px: { xs: 2, sm: 3 }, py: 2 }}>
        <Stack spacing={1.25}>
          <Typography variant="h4">已绑定玩家</Typography>
          {!view.links.length && (
            <Typography variant="body2" color="text.secondary">
              暂无已绑定玩家。
            </Typography>
          )}
          <Stack divider={<Divider />}>
            {view.links.map((player) => (
              <Stack
                key={player.id}
                py={1}
                direction="row"
                justifyContent="space-between"
                alignItems="center"
                gap={1}
              >
                <Stack spacing={0.25} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography variant="subtitle2">{title(player)}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {player.qqNumber && `QQ ${player.qqNumber} · `}绑定于{' '}
                    {formatDate(player.boundAt)}
                  </Typography>
                </Stack>
                <Stack
                  direction="row"
                  flexWrap="wrap"
                  justifyContent="end"
                  alignItems="center"
                  gap={0.75}
                >
                  <Chip
                    size="small"
                    variant="outlined"
                    label={player.groupAuthorized ? '群指令已开通' : '待验证'}
                  />
                  {view.canConfigure && (
                    <Button size="small" color="error" onClick={() => setUnlinking(player)}>
                      解除绑定
                    </Button>
                  )}
                </Stack>
              </Stack>
            ))}
          </Stack>
        </Stack>
      </Surface>
      <Surface sx={{ p: { xs: 2, sm: 3 } }}>
        <Stack spacing={1}>
          <Typography variant="h4">使用指令</Typography>
          <Typography variant="body2">
            在 QQ 群 @机器人 发送「{activeAliases.bind[0]} SteamID」即可绑定并使用群指令。
          </Typography>
          <Typography variant="body2">
            群内发送「{activeAliases.direct[0]}」查看本服直连地址，无需绑定。绑定后发送「
            {activeAliases.profile[0]}」查看角色、会员和金币信息。
          </Typography>
          <Typography variant="body2">
            游戏内可直接使用
            {gamePlayerCommandKinds
              .filter((kind) => kind !== 'coin-double' || draft.coinDouble.enabled)
              .map((kind) => '「/' + activeAliases[kind][0] + '」')
              .join('、')}
            。游戏与群内共用领奖记录。
          </Typography>
          <Typography variant="body2">
            管理员发送「{activeAliases['red-packet-send'][0]} 总金币 份数」发红包，玩家在群内发送「
            {activeAliases['red-packet-claim'][0]}」领取。
          </Typography>
          {draft.coinRob.enabled && (
            <Typography variant="body2">
              在 QQ 发送「{activeAliases['coin-rob'][0]} @玩家」抢金币。
            </Typography>
          )}
          {draft.coinDouble.enabled && (
            <Typography variant="body2">
              群内发送「{activeAliases['coin-double'][0]} 金额」，游戏内发送「/
              {activeAliases['coin-double'][0]} 金额」。成功按倍率结算，失败扣除投入金币。
            </Typography>
          )}
          <Typography variant="body2">
            群内发送「{activeAliases['coin-transfer'][0]} @玩家
            金额」向同一互通组的玩家转账，也可使用对方的 SteamID。
          </Typography>
          <Typography variant="body2">
            玩家可在 QQ 内编辑自己的群名片，群管理员也可在 QQ
            内修改。用户管理提供群名片参考与解除绑定。
          </Typography>
          <Typography variant="body2">
            掉线后提示仍在游戏中，已绑定玩家可在 QQ 群 @机器人 发送「{activeAliases.logout[0]}
            」断开自己的游戏连接，再重新进服。
          </Typography>
          <Typography variant="body2">
            管理员可在群内 @机器人 后发送「{activeAliases.lookup[0]} @玩家」或填写对方的 SteamID。
            发放奖励可用「{activeAliases.coins[0]} @玩家 金额」和「{activeAliases.vip[0]} @玩家 vip3
            30」。
          </Typography>
        </Stack>
      </Surface>
      {unlinking && (
        <ConfirmDialog
          title="解除 QQ 绑定"
          message={`确认解除 ${title(unlinking)} 的 QQ 绑定？`}
          onClose={() => setUnlinking(null)}
          onConfirm={unlink}
          destructive
        />
      )}
    </Stack>
  );
}
