import { useEffect, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Button,
  Chip,
  Divider,
  IconButton,
  LinearProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { TrashIcon } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { playerLinkSettingsSchema } from '@ark-control/common';
import type {
  PlayerLinkSettings as LinkSettings,
  PlayerLinkSummary,
  PlayerLinkView,
} from '@ark-control/common';
import { request } from '@/api';
import { useUiStore } from '@/store';
import ConfirmDialog from './ConfirmDialog';
import Surface from './Surface';
import { formatDate } from './common';

const title = (player: PlayerLinkSummary) =>
  player.nickname ? `${player.nickname} · ${player.steamId}` : player.steamId;
const coinInput = { min: 0, max: 100000000, step: 1 };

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
  const options = links.filter((link) => link.groupId === settings.groupId);
  const numbersValid = playerLinkSettingsSchema.safeParse(settings).success;
  const activeGroup = groups.some((group) => group.id === settings.groupId);
  const groupMissing = !!settings.groupId && !activeGroup && canConfigure;

  const changePrize = (index: number, changes: Partial<LinkSettings['lottery'][number]>) => {
    onChange({
      ...settings,
      lottery: settings.lottery.map((prize, i) => (i === index ? { ...prize, ...changes } : prize)),
    });
  };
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
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField
            fullWidth
            type="number"
            label="新手礼包金币"
            disabled={!canEdit}
            value={settings.welcomeCoins}
            onChange={(event) =>
              onChange({ ...settings, welcomeCoins: Number(event.target.value) })
            }
            slotProps={{ htmlInput: coinInput }}
            helperText="每名玩家领取一次，填 0 关闭。"
          />
          <TextField
            fullWidth
            type="number"
            label="每日打卡金币"
            disabled={!canEdit}
            value={settings.checkInCoins}
            onChange={(event) =>
              onChange({ ...settings, checkInCoins: Number(event.target.value) })
            }
            slotProps={{ htmlInput: coinInput }}
            helperText="按北京时间每日零点重置，填 0 关闭。"
          />
        </Stack>
        <Divider />
        <Stack direction="row" justifyContent="space-between" alignItems="center">
          <Typography variant="subtitle1">每日抽奖奖池</Typography>
          {canConfigure && (
            <Button
              disabled={!canEdit || settings.lottery.length >= 30}
              onClick={() =>
                onChange({ ...settings, lottery: [...settings.lottery, { coins: 0, weight: 1 }] })
              }
            >
              添加奖项
            </Button>
          )}
        </Stack>
        <Typography variant="body2" color="text.secondary">
          每日免费抽一次。概率按权重分配，0 金币表示未中奖。清空奖池可关闭。
        </Typography>
        {settings.lottery.map((prize, index) => (
          <Stack key={index} direction="row" alignItems="center" spacing={1}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label="金币"
              disabled={!canEdit}
              value={prize.coins}
              onChange={(event) => changePrize(index, { coins: Number(event.target.value) })}
              slotProps={{ htmlInput: coinInput }}
            />
            <TextField
              fullWidth
              size="small"
              type="number"
              label="权重"
              disabled={!canEdit}
              value={prize.weight}
              onChange={(event) => changePrize(index, { weight: Number(event.target.value) })}
              slotProps={{ htmlInput: { min: 1, max: 10000, step: 1 } }}
            />
            {canConfigure && (
              <IconButton
                aria-label="移除奖项"
                disabled={!canEdit}
                onClick={() =>
                  onChange({ ...settings, lottery: settings.lottery.filter((_, i) => i !== index) })
                }
              >
                <TrashIcon size={19} />
              </IconButton>
            )}
          </Stack>
        ))}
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
                  helperText="限本群已绑定玩家，可在群里发金币和 VIP。"
                />
              )}
            />
            <Button
              variant="contained"
              disabled={!canEdit || !numbersValid || !activeGroup}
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
            lottery: [],
            moderatorSteamIds: [],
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
            玩家在游戏里输入「/绑定 QQ号」，再用自己的 QQ 到群内 @机器人 发送游戏返回的绑定码。
          </Typography>
          <Typography variant="body2">
            绑定后使用「/资料」「/新手礼包」「/打卡」「/抽奖」。游戏和群内共享领奖记录。
          </Typography>
          <Typography variant="body2">
            群内 @机器人 后可用「/加金币 @玩家 金额」「/加VIP @玩家 vip3 30」。群主可用「/授权
            @玩家」或「/撤销授权 @玩家」。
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
