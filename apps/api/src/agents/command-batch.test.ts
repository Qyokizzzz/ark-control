import { expect, it } from 'vitest';
import { commandBatch } from './command-batch';

it('leases one lifecycle action per map, respecting maintenance and older agents', () => {
  const cancel = { instanceId: 'a', kind: 'force-stop' } as const;
  const start = { instanceId: 'b', kind: 'start' } as const;
  const restart = { instanceId: 'c', kind: 'restart' } as const;
  const stop = { instanceId: 'd', kind: 'stop' } as const;
  const update = { instanceId: 'e', kind: 'update' } as const;
  const queue = [
    cancel,
    start,
    { ...start, instanceId: 'a' },
    restart,
    stop,
    update,
    { ...start, instanceId: 'f' },
  ];
  expect(commandBatch(queue, true)).toEqual([cancel, start, restart, stop]);
  expect(commandBatch(queue, false)).toEqual([cancel]);
  expect(commandBatch([update, start], true)).toEqual([update]);
});

it('dispatches RCON to multiple maps together without issuing two commands to one map', () => {
  const a = { instanceId: 'a', kind: 'rcon' } as const;
  const b = { instanceId: 'b', kind: 'rcon' } as const;
  expect(commandBatch([a, a, b], true)).toEqual([a, b]);
});
