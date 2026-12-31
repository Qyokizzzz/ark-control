import { useState } from 'react';
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import { CheckCircleIcon, UserListIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { Instance, ManagedPlayer } from '@ark-control/common';
import { formatDate } from '@/components';
import type { playerSurvivors } from './player-survivors';

export default function PlayerSurvivors({
  player,
  view,
  maps,
}: {
  player: ManagedPlayer;
  view: ReturnType<typeof playerSurvivors>;
  maps: Pick<Instance, 'id' | 'name' | 'mapLabel' | 'gamePort'>[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { roles, current, currentMapId, characterName, characterId, tribe } = view;
  const unknown = t('待采集');
  const mapName = (id?: string | null) => {
    const map = maps.find((item) => item.id === id);
    return map
      ? [map.name, map.mapLabel !== map.name && map.mapLabel, map.gamePort]
          .filter(Boolean)
          .join(' · ')
      : id || unknown;
  };
  const tribeName = (value: typeof tribe) =>
    value === null ? t('无部落') : value?.name || unknown;
  const online = player.onlineMaps.length > 0 && !current?.uploaded;
  return (
    <>
      <Box
        sx={{
          mt: 2,
          p: 2,
          borderRadius: 2,
          bgcolor: 'action.hover',
          display: 'grid',
          alignItems: 'center',
          gridTemplateColumns: { xs: '1fr auto', md: '1fr 1.25fr 1fr auto' },
          gap: 2,
          overflowWrap: 'anywhere',
        }}
      >
        {[
          [
            online ? t('当前角色') : t('最后离线角色'),
            characterName || unknown,
            t('角色 ID') + ' · ' + (characterId || '—'),
          ],
          [t('部落名'), tribeName(tribe), t('部落 ID') + ' · ' + (tribe?.id || '—')],
          [
            online ? t('所在地图') : t('最后离线地图'),
            current?.uploaded ? t('角色已上传') : mapName(currentMapId),
            current?.uploaded ? mapName(currentMapId) : '',
          ],
        ].map(([label, value, extra], i) => (
          <Box
            key={label}
            sx={{ minWidth: 0, gridColumn: { xs: i === 0 ? '1' : '1 / -1', md: 'auto' } }}
          >
            <Typography variant="caption" color="text.secondary">
              {label}
            </Typography>
            <Typography fontWeight={650}>{value}</Typography>
            {extra && (
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {extra}
              </Typography>
            )}
          </Box>
        ))}
        <Button
          variant="outlined"
          size="small"
          startIcon={<UserListIcon size={17} />}
          sx={{ gridColumn: { xs: 2, md: 'auto' }, gridRow: { xs: 1, md: 'auto' } }}
          onClick={() => setOpen(true)}
        >
          {t('详情')}
        </Button>
      </Box>
      {open && (
        <Dialog open onClose={() => setOpen(false)} fullWidth maxWidth="sm">
          <DialogTitle>
            {t('角色详情')} · {player.steamName || player.name}
            <Typography component="div" variant="body2" color="text.secondary">
              SteamID {player.steamId}
            </Typography>
          </DialogTitle>
          <DialogContent dividers>
            <Stack gap={2}>
              {!roles.length && (
                <Typography color="text.secondary">
                  {t('尚未采集到角色 ID，请等待游戏服上报。')}
                </Typography>
              )}
              {roles.map((role) => {
                const active = online && current?.id === role.id;
                return (
                  <Box
                    key={role.id}
                    sx={{ border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden' }}
                  >
                    <Stack
                      direction="row"
                      gap={1}
                      alignItems="center"
                      justifyContent="space-between"
                      sx={{ bgcolor: 'action.hover', p: 2 }}
                    >
                      <Box sx={{ overflowWrap: 'anywhere' }}>
                        <Typography fontWeight={700}>{role.name || unknown}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          {t('角色 ID')} · {role.id}
                        </Typography>
                      </Box>
                      {role.uploaded && <Chip size="small" label={t('角色已上传')} />}
                      {active && <Chip size="small" color="success" label={t('在线')} />}
                    </Stack>
                    {Object.entries(role.maps)
                      .sort(([, a], [, b]) => b.observedAt.localeCompare(a.observedAt))
                      .map(([id, entry]) => {
                        const marked = !role.uploaded && id === role.lastMapId;
                        return (
                          <Stack
                            key={id}
                            gap={0.5}
                            sx={{
                              p: 2,
                              borderTop: 1,
                              borderColor: 'divider',
                              overflowWrap: 'anywhere',
                            }}
                          >
                            <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
                              <Typography fontWeight={600}>{mapName(id)}</Typography>
                              {marked && (
                                <Chip
                                  size="small"
                                  icon={<CheckCircleIcon weight="fill" />}
                                  color="primary"
                                  variant="outlined"
                                  label={active ? t('当前地图') : t('最后离线地图')}
                                />
                              )}
                            </Stack>
                            <Typography variant="body2">
                              {tribeName(entry.tribe)} · {t('部落 ID')} {entry.tribe?.id || '—'}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {t('最近出现')} {formatDate(entry.observedAt)}
                            </Typography>
                          </Stack>
                        );
                      })}
                  </Box>
                );
              })}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setOpen(false)}>{t('关闭')}</Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
