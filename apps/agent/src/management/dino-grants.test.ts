import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DINO_GRANT_PLUGIN, DINO_GRANT_READY, DINO_GRANT_RCON } from '@ark-control/common';
import type { AgentInstance, DinoGrantReceipt, DinoGrantTicket } from '@ark-control/common';
import { DinoGrantRuntime } from './dino-grants';

it.runIf(process.platform === 'win32')(
  'replays the delivery receipt after restarting only the agent',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'ark-dino-grant-'));
    const instanceId = randomUUID();
    const ticket: DinoGrantTicket = {
      id: randomUUID(),
      leaseId: randomUUID(),
      instanceId,
      speciesId: 'bionicstego_character_bp',
      steamId: '76561198000000001',
      levelCap: 500,
      rconPort: 27020,
      rconPassword: 'fixture',
      stats: {
        health: 254,
        weight: 157,
        stamina: 0,
        oxygen: 0,
        food: 0,
        melee: 0,
        speed: 0,
        crafting: 0,
      },
    };
    const map = {
      id: instanceId,
      status: 'running',
      plugins: {
        installed: [DINO_GRANT_PLUGIN],
        loaded: [DINO_GRANT_PLUGIN],
        checkedAt: '',
        pid: 1,
      },
    } as AgentInstance;
    const commands: string[] = [];
    const receipts: DinoGrantReceipt[] = [];
    let deliveries = 0;
    let polls = 0;
    let started = false;

    const client = {
      async request<T>(path: string, payload?: unknown): Promise<T> {
        if (path === '/dino-grants/poll') return (polls++ ? null : ticket) as T;
        if (path.endsWith('/start')) {
          started = true;
          return { started } as T;
        }
        receipts.push(payload as DinoGrantReceipt);
        if (receipts.length === 1) throw new Error('connection dropped after delivery');
        return { accepted: true } as T;
      },
    };
    const send = async (
      _ticket: DinoGrantTicket,
      command: string,
      accepts: (reply: string) => boolean,
    ) => {
      commands.push(command);
      if (command === DINO_GRANT_RCON) {
        expect(accepts(DINO_GRANT_READY)).toBe(true);
        return DINO_GRANT_READY;
      }
      expect(started).toBe(true);
      expect(accepts('Server received, But no response!!')).toBe(false);
      expect(accepts(DINO_GRANT_READY + ' ' + randomUUID() + ' delivered')).toBe(false);
      deliveries++;
      const reply = DINO_GRANT_READY + ' ' + ticket.leaseId + ' delivered';
      expect(accepts(reply)).toBe(true);
      return reply;
    };

    try {
      await expect(
        new DinoGrantRuntime(root, client, new Set(), send).cycle([map]),
      ).rejects.toThrow('connection dropped after delivery');
      await new DinoGrantRuntime(root, client, new Set(), send).cycle([map]);
      expect(deliveries).toBe(1);
      expect(commands[1]?.split(' ').slice(4)).toEqual([
        '500',
        '254',
        '0',
        '0',
        '0',
        '157',
        '0',
        '0',
        '0',
      ]);
      expect(receipts).toEqual([
        { leaseId: ticket.leaseId, outcome: 'delivered' },
        { leaseId: ticket.leaseId, outcome: 'delivered' },
      ]);
    } finally {
      await rm(join(root, 'dino-grant-receipts.json'), { force: true });
      await rmdir(root);
    }
  },
);
