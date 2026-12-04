import { useEffect, useState } from 'react';
import { Alert, MenuItem, Tab, Tabs, TextField } from '@mui/material';
import type { PlayerScope } from '@ark-control/common';
import { request } from '@/api';
import { Empty, PageHeading, PageLoading } from '@/components';
import PlayerGuardLogs from '@/components/PlayerGuardLogs';
import PlayerLinkSettings from '@/components/PlayerLinkSettings';
import { useWorkspaceSelection } from '@/store/workspace-selection';

type View = 'anomalies' | 'ballistics' | 'links';

function GuardContent() {
  const [scopes, setScopes] = useState<PlayerScope[] | null>(null);
  const [scope, setScope] = useState('');
  const [tab, setTab] = useState<View>('anomalies');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void request<PlayerScope[]>('/player-guard/scopes').then(
      (value) => {
        if (!active) return;
        setScopes(value);
        setScope(value[0]?.id ?? '');
      },
      (failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : '加载地图失败。');
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <PageHeading
        title="玩家防护"
        description="查看游戏拦截和弹道记录，管理互通组的 QQ 绑定与奖励。"
      />
      {error ? (
        <Alert severity="error">{error}</Alert>
      ) : !scopes ? (
        <PageLoading />
      ) : !scopes.length ? (
        <Empty title="没有可查看的互通组或独立服" />
      ) : (
        <>
          <TextField
            select
            label="互通组 / 独立服"
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            sx={{ width: { xs: '100%', sm: 300 } }}
          >
            {scopes.map(({ id, name }) => (
              <MenuItem key={id} value={id}>
                {name}
              </MenuItem>
            ))}
          </TextField>
          <Tabs
            value={tab}
            onChange={(_, value: View) => setTab(value)}
            variant="scrollable"
            sx={{ mt: 2, mb: 2 }}
          >
            <Tab value="anomalies" label="异常日志" />
            <Tab value="ballistics" label="弹道分析" />
            <Tab value="links" label="QQ 联动" />
          </Tabs>
          {tab === 'links' ? (
            <PlayerLinkSettings key={scope} scopeId={scope} />
          ) : (
            <PlayerGuardLogs key={scope + tab} scopeId={scope} stream={tab} />
          )}
        </>
      )}
    </>
  );
}

export default function PlayerGuard() {
  const active = useWorkspaceSelection((state) => state.active?.id);
  return <GuardContent key={active} />;
}
