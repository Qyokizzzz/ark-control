import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  DINO_GRANT_PLUGIN,
  DINO_GRANT_RCON,
  DINO_GRANT_RULES_RCON,
  DINO_GRANT_RULES_READY,
  PLAYER_GRANTS_READY,
  getDinoGrantSpecies,
  getMaterialGrantItem,
} from '@ark-control/common';
import type { AgentInstance, PlayerGrantReceipt, PlayerGrantTicket } from '@ark-control/common';
import { atomicJson, inside, readJson } from '@/files';
import { DinoGrantRuntime } from './dino-grants';

it
  .runIf(process.platform === 'win32')
  .each(['partial materials', 'Titan soul trap', 'map rules'] as const)(
  'replays the %s receipt without granting it twice',
  async (operation) => {
    const root = await mkdtemp(join(tmpdir(), 'ark-player-grant-'));
    const instanceId = randomUUID();
    const itemId = 'primalitemresource_thatch';
    const delivery = {
      id: randomUUID(),
      leaseId: randomUUID(),
      instanceId,
      steamId: '76561198000000001',
      rconPort: 27020,
      rconPassword: 'fixture',
    };
    const speciesId = 'forestkaiju_character_bp';
    const ticket: PlayerGrantTicket = (() => {
      switch (operation) {
        case 'map rules':
          return { ...delivery, kind: 'dino-map-info' };
        case 'Titan soul trap':
          return {
            ...delivery,
            kind: 'dino',
            speciesId,
            mode: 'soul',
            level: 2250,
            stats: {
              health: 0,
              food: 0,
              stamina: 0,
              oxygen: 0,
              speed: 0,
              crafting: 0,
              melee: 0,
              weight: 0,
            },
          };
        default:
          return { ...delivery, kind: 'materials', itemIds: [itemId], quantity: 30000 };
      }
    })();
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
    const receipt: PlayerGrantReceipt = (() => {
      switch (ticket.kind) {
        case 'dino':
          return { leaseId: ticket.leaseId, outcome: 'delivered', mode: 'soul' };
        case 'dino-map-info':
          return {
            leaseId: ticket.leaseId,
            outcome: 'delivered',
            mapRules: { mapCap: 450, soulStorageAvailable: false },
          };
        default:
          return {
            leaseId: ticket.leaseId,
            outcome: 'partial',
            amounts: [{ id: itemId, delivered: 29900 }],
          };
      }
    })();
    const receipts: PlayerGrantReceipt[] = [];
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
        receipts.push(payload as PlayerGrantReceipt);
        if (receipts.length === 1) throw new Error('connection dropped after delivery');
        return { accepted: true } as T;
      },
    };
    const send = async (
      _ticket: PlayerGrantTicket,
      command: string,
      accepts: (reply: string) => boolean,
    ) => {
      if (ticket.kind === 'dino-map-info' && command === DINO_GRANT_RULES_RCON) {
        expect(accepts(DINO_GRANT_RULES_READY)).toBe(true);
        expect(accepts(PLAYER_GRANTS_READY)).toBe(false);
        return DINO_GRANT_RULES_READY;
      }
      if (command === DINO_GRANT_RCON) {
        expect(ticket.kind).not.toBe('dino-map-info');
        expect(accepts(PLAYER_GRANTS_READY)).toBe(true);
        expect(accepts('ARK_CONTROL_DINO_GRANT_V1')).toBe(false);
        return PLAYER_GRANTS_READY;
      }
      expect(started).toBe(true);
      expect(command).toBe(DINO_GRANT_RCON + ' ' + ticket.leaseId);
      expect(accepts('Server received, But no response!!')).toBe(false);
      expect(accepts(PLAYER_GRANTS_READY + ' ' + randomUUID())).toBe(false);
      const dir = inside(root, 'instances', instanceId, 'ShooterGame', 'Saved', 'ArkControlGrants');
      const request = await readJson(inside(dir, ticket.leaseId + '.json'), null);
      expect(request).toMatchObject({
        kind: ticket.kind,
        leaseId: ticket.leaseId,
        steamId: ticket.steamId,
      });
      if (ticket.kind === 'dino') {
        expect(request).toMatchObject({
          blueprint: getDinoGrantSpecies(speciesId)?.blueprint,
          fixedLevel: 2250,
          expectedLevel: 2250,
          expectedMode: 'soul',
        });
      } else if (ticket.kind === 'materials') {
        expect(request).toMatchObject({
          quantity: 30000,
          items: [{ id: itemId, blueprint: getMaterialGrantItem(itemId)?.blueprint }],
        });
      }
      deliveries++;
      await atomicJson(inside(dir, ticket.leaseId + '.receipt.json'), receipt);
      const reply = PLAYER_GRANTS_READY + ' ' + ticket.leaseId;
      expect(accepts(reply)).toBe(true);
      return reply;
    };

    try {
      await expect(
        new DinoGrantRuntime(root, client, new Set(), send).cycle([map]),
      ).rejects.toThrow('connection dropped after delivery');
      await new DinoGrantRuntime(root, client, new Set(), send).cycle([map]);
      expect(deliveries).toBe(1);
      expect(receipts).toEqual([receipt, receipt]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
