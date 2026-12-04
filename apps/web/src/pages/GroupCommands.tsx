import { useEffect, useState } from 'react';
import { Alert, Button, MenuItem, Stack, TextField } from '@mui/material';
import { ArrowLeftIcon } from '@phosphor-icons/react';
import { Link, useParams } from 'react-router';
import { instanceTarget } from '@ark-control/common';
import type { PlayerScope } from '@ark-control/common';
import { request } from '@/api';
import { Empty, PageHeading, PageLoading } from '@/components';
import PlayerLinkSettings from '@/components/PlayerLinkSettings';
import { useWorkspaceStore } from '@/store';
import { useWorkspaceCan } from '@/store/workspace-selection';

function CommandSettings({ botId }: { botId: string }) {
  const [scopes, setScopes] = useState<PlayerScope[] | null>(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void request<PlayerScope[]>(`/bots/${encodeURIComponent(botId)}/group-commands/scopes`).then(
      (value) => {
        if (!active) return;
        setScopes(value);
        setSelected(value[0]?.id ?? '');
      },
      (failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : '无法加载互通组。');
      },
    );
    return () => {
      active = false;
    };
  }, [botId]);
  if (error) return <Alert severity="error">{error}</Alert>;
  if (!scopes) return <PageLoading />;
  if (!scopes.length) return <Empty title="没有可查看的互通组或独立服" />;
  return (
    <Stack spacing={2}>
      <TextField
        select
        label="互通组 / 独立服"
        value={selected}
        onChange={(event) => setSelected(event.target.value)}
        sx={{ width: { xs: '100%', sm: 320 } }}
      >
        {scopes.map(({ id, name }) => (
          <MenuItem key={id} value={id}>
            {name}
          </MenuItem>
        ))}
      </TextField>
      <PlayerLinkSettings key={selected} scopeId={selected} botId={botId} />
    </Stack>
  );
}

export default function GroupCommands() {
  const { botId } = useParams();
  const data = useWorkspaceStore((state) => state.data);
  const bot = data?.bots.find((item) => item.id === botId);
  const can = useWorkspaceCan();
  const canInstall = data?.instances.some((map) => can('plugins.install', instanceTarget(map)));
  return (
    <>
      <Button component={Link} to="/bots" startIcon={<ArrowLeftIcon size={17} />} sx={{ mb: 2 }}>
        QQ 机器人
      </Button>
      {bot?.businesses?.includes('group-commands') ? (
        <>
          <PageHeading
            title="群指令"
            description={bot.name}
            action={
              canInstall && (
                <Button component={Link} to="/instances/plugins" variant="outlined">
                  管理游戏插件
                </Button>
              )
            }
          />
          <CommandSettings key={bot.id} botId={bot.id} />
        </>
      ) : (
        <Alert severity="warning">此机器人的群指令业务尚未开通或不可访问。</Alert>
      )}
    </>
  );
}
