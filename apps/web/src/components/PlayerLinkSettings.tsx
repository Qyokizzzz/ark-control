import { useEffect, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Divider,
  LinearProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Link } from 'react-router';
import {
  defaultPlayerCommandAliases,
  gamePlayerCommandKinds,
  playerCommandAliasesSchema,
  playerCommandKinds,
  playerLinkSettingsSchema,
} from '@ark-control/common';
import type {
  PlayerLinkSettings as LinkSettings,
  PlayerLinkSummary,
  PlayerLinkView,
  PlayerCommandKind,
} from '@ark-control/common';
import { request } from '@/api';
import { useUiStore } from '@/store';
import ConfirmDialog from './ConfirmDialog';
import LotteryPrizeEditor from './LotteryPrizeEditor';
import Surface from './Surface';
import { formatDate } from './common';

const title = (player: PlayerLinkSummary) =>
  player.nickname ? `${player.nickname} · ${player.steamId}` : player.steamId;
const coinInput = { min: 0, max: 100000000, step: 1 };
const commandLabels: Record<PlayerCommandKind, string> = {
  bind: '绑定 QQ',
  welcome: '新手礼包',
  'check-in': '打卡',
  lottery: '抽奖',
  profile: '查询资料',
  logout: '下线',
  nickname: '设置昵称',
  coins: '发放金币',
  vip: '发放 VIP',
  authorize: '授权群管理员',
  revoke: '撤销群授权',
};
const gameKinds = new Set<PlayerCommandKind>(gamePlayerCommandKinds);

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
  const { canConfigure, groups, links, settings } = value;
  const canEdit = canConfigure && !busy;
  const options = links.filter((link) => link.groupId === settings.groupId && link.groupAuthorized);
  const settingsValid = playerLinkSettingsSchema.safeParse(settings).success;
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
            onChange={(event) =>
              onChange({ ...settings, groupId: event.target.value, moderatorSteamIds: [] })
            }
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
          {settings.checkInSource === 'shop' ? (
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
              helperText="按玩家当前权限组的 ArkShop 回馈乘以倍率，向下取整。填 0 关闭。"
            />
          ) : (
            <TextField
              fullWidth
              type="number"
              label="固定打卡金币"
              disabled={!canEdit}
              value={settings.checkInCoins}
              onChange={(event) =>
                onChange({ ...settings, checkInCoins: Number(event.target.value) })
              }
              slotProps={{ htmlInput: coinInput }}
              helperText="每次打卡的固定金币，填 0 关闭。"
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
        <Divider />
        <LotteryPrizeEditor
          prizes={settings.lottery}
          canConfigure={canConfigure}
          disabled={!canEdit}
          onChange={(lottery) => onChange({ ...settings, lottery })}
        />
        <Divider />
        <Typography variant="subtitle1">指令设置</Typography>
        {canConfigure && (
          <Typography variant="body2" color="text.secondary">
            输入以 / 开头的指令，按回车添加。每项可保留多个指令，游戏和 QQ 群共用标有「游戏 /
            QQ」的指令。
          </Typography>
        )}
        <Box
          sx={{
            display: 'grid',
            gap: 2,
            gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
          }}
        >
          {playerCommandKinds.map((kind) => {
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
                    aliases: { ...settings.aliases, [kind]: aliases.map((alias) => alias.trim()) },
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
        {canConfigure && (
          <>
            <Divider />
            <Autocomplete
              multiple
              options={options}
              disabled={!canEdit}
              isOptionEqualToValue={(option, selected) => option.steamId === selected.steamId}
              value={options.filter((link) => settings.moderatorSteamIds.includes(link.steamId))}
              getOptionLabel={title}
              onChange={(_, players) =>
                onChange({
                  ...settings,
                  moderatorSteamIds: players.map((player) => player.steamId),
                })
              }
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="授权群管理员"
                  helperText="可授权已开通群指令的玩家在群里发金币和 VIP。"
                />
              )}
            />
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
          data.settings ?? {
            scopeId,
            revision: data.revision,
            groupId: '',
            welcomeCoins: 0,
            checkInCoins: 0,
            checkInSource: 'shop',
            checkInMultiplier: 1,
            checkInIntervalMinutes: 0,
            lottery: [],
            moderatorSteamIds: [],
            aliases: defaultPlayerCommandAliases,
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
      moderatorSteamIds: settings.moderatorSteamIds.filter((id) => id !== steamId),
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
                    QQ {player.qqNumber} · {formatDate(player.boundAt)}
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
                    label={player.groupAuthorized ? '群指令已开通' : '游戏内已绑定'}
                  />
                  {view.settings?.moderatorSteamIds.includes(player.steamId) && (
                    <Chip size="small" label="群管理员" />
                  )}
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
            玩家在游戏里输入「{activeAliases.bind[0]} QQ号」，绑定后即可在游戏里使用奖励指令。
          </Typography>
          <Typography variant="body2">
            绑定后可使用{' '}
            {(['profile', 'welcome', 'check-in', 'lottery'] as const)
              .map((kind) => `「${activeAliases[kind][0]}」`)
              .join('、')}
            。
          </Typography>
          <Typography variant="body2">
            想在 QQ 群里查询或领奖的玩家，可在游戏里输入「{activeAliases.bind[0]}{' '}
            群」，按提示开通群指令。两个渠道共享领奖记录。
          </Typography>
          <Typography variant="body2">
            掉线后提示仍在游戏中，可在 QQ 群 @机器人 发送「{activeAliases.logout[0]}
            」断开自己的游戏连接，再重新进服。
          </Typography>
          <Typography variant="body2">
            群内 @机器人 后可用「{activeAliases.coins[0]} @玩家 金额」和「{activeAliases.vip[0]}{' '}
            @玩家 vip3 30」。群主可用「{activeAliases.authorize[0]} @玩家」或「
            {activeAliases.revoke[0]} @玩家」。
          </Typography>
        </Stack>
      </Surface>
      {unlinking && (
        <ConfirmDialog
          title="解除 QQ 绑定"
          message={`确认解除 ${title(unlinking)} 的绑定并撤销群内发放权限？`}
          onClose={() => setUnlinking(null)}
          onConfirm={unlink}
          destructive
        />
      )}
    </Stack>
  );
}
