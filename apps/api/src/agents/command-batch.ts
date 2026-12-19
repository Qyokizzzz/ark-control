import type { Command } from '@ark-control/common';

const parallelKinds = new Set(['start', 'restart', 'stop', 'force-stop', 'rcon']);

// Preserve queue order and the priority of startup cancellations. Maintenance
// commands remain separate, and a map can only receive one lease per poll.
export function commandBatch<T extends Pick<Command, 'kind' | 'instanceId'>>(
  queue: T[],
  parallel: boolean,
): T[] {
  if (!parallel || !queue.length || !parallelKinds.has(queue[0]!.kind)) return queue.slice(0, 1);
  const selected = new Map<string, T>();
  for (const command of queue) {
    if (selected.has(command.instanceId)) continue;
    if (!parallelKinds.has(command.kind)) break;
    selected.set(command.instanceId, command);
  }
  return [...selected.values()];
}
