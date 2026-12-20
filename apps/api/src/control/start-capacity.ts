import { effectiveGameConfig, estimateCapacity } from '@ark-control/common';
import type { Command, Host, Instance } from '@ark-control/common';

// Reserve only admitted launches. A heartbeat may still show a stopped map before its PID arrives.
export function startCapacity(host: Host, target: Instance, maps: Instance[], commands: Command[]) {
  const pending = new Map(
    commands.filter((c) => ['start', 'restart'].includes(c.kind)).map((c) => [c.instanceId, c]),
  );
  const peers = maps
    .filter((m) => m.hostId === host.id && m.id !== target.id)
    .map((map): Instance => {
      const command = pending.get(map.id);
      if (map.pid || !command) return map;
      const waiting = command.status === 'queued' && command.payload.waitForCapacity === true;
      return { ...map, status: waiting ? 'stopped' : 'starting', memoryMb: 0 };
    });
  const settings = effectiveGameConfig(target.config);
  const estimate = estimateCapacity(
    { ...host, status: 'online' },
    peers,
    settings.maxPlayers,
    settings.modIds.length,
  );
  const metrics = host.metrics;
  const diskFull =
    metrics?.gameDiskMeasured === true && metrics.diskTotalGb > 0 && metrics.diskFreeGb === 0;
  const reason = estimate.blockingReasons.join(' ');
  return {
    diskFull,
    reason,
    waiting: reason && !diskFull ? '等待启动资源，主机上报后自动重试。' + reason : '',
  };
}
