import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  DINO_GRANT_PLUGIN,
  DINO_GRANT_RCON,
  DINO_GRANT_RULES_RCON,
  DINO_GRANT_RULES_READY,
  PLAYER_GRANTS_READY,
  STRYDER_RIGS_RCON,
  STRYDER_RIGS_READY,
  STRYDER_SPECIES_ID,
  getDinoGrantSpecies,
  getMaterialGrantItem,
} from '@ark-control/common';
import type { AgentInstance, PlayerGrantReceipt, PlayerGrantTicket } from '@ark-control/common';
import { atomicJson, inside, readJson } from '@/files';
import { DinoGrantRuntime } from './dino-grants';
import { pluginDirectory } from './shop';

it
  .runIf(process.platform === 'win32')
  .each([
    'partial materials',
    'background materials',
    'cancelled background materials',
    'male pod',
    'female pod',
    'outdated pod',
    'Titan soul trap',
    'map rules',
    'Stryder soul trap with selected rigs',
    'legacy Stryder spawn',
    'outdated Stryder plugin',
  ] as const)('replays the %s receipt without granting it twice', async (operation) => {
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
  const isStryder = operation.includes('Stryder');
  const pod = operation.endsWith(' pod');
  const staged = operation.includes('background materials') || pod;
  const cancelled = operation === 'cancelled background materials';
  const folder = inside(root, 'instances', instanceId, 'ShooterGame', 'Saved', 'ArkControlGrants');
  const speciesId = pod
    ? 'rex_character_bp'
    : isStryder
      ? STRYDER_SPECIES_ID
      : 'forestkaiju_character_bp';
  const ticket: PlayerGrantTicket = (() => {
    switch (operation) {
      case 'map rules':
        return { ...delivery, kind: 'dino-map-info' };
      case 'Stryder soul trap with selected rigs':
      case 'legacy Stryder spawn':
      case 'outdated Stryder plugin':
      case 'Titan soul trap':
      case 'male pod':
      case 'female pod':
      case 'outdated pod':
        return {
          ...delivery,
          kind: 'dino',
          speciesId,
          female: pod ? operation === 'female pod' : undefined,
          mode: pod ? 'pod' : operation === 'legacy Stryder spawn' ? 'spawn' : 'soul',
          level: pod ? 1 : isStryder ? 225 : 2250,
          stryderRigs: isStryder ? { head: 3, body: 2 } : undefined,
          stats: {
            health: isStryder ? 224 : 0,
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
        if (operation === 'outdated pod')
          return { leaseId: ticket.leaseId, outcome: 'gender-plugin-outdated' };
        return operation === 'outdated Stryder plugin'
          ? { leaseId: ticket.leaseId, outcome: 'plugin-unavailable' }
          : { leaseId: ticket.leaseId, outcome: 'delivered', mode: ticket.mode };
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
        started = !cancelled;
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
    if (isStryder && command === STRYDER_RIGS_RCON) {
      expect(accepts(STRYDER_RIGS_READY)).toBe(true);
      expect(accepts(PLAYER_GRANTS_READY)).toBe(false);
      return operation === 'outdated Stryder plugin' ? PLAYER_GRANTS_READY : STRYDER_RIGS_READY;
    }
    if (command === DINO_GRANT_RCON) {
      expect(isStryder).toBe(false);
      expect(ticket.kind).not.toBe('dino-map-info');
      expect(accepts(PLAYER_GRANTS_READY)).toBe(true);
      expect(accepts('ARK_CONTROL_DINO_GRANT_V1')).toBe(false);
      return PLAYER_GRANTS_READY;
    }
    if (staged && command.includes(' prepare ')) {
      expect(started).toBe(false);
      const ack = 'ARK_CONTROL_GRANT_IO_V1 preparing ' + ticket.leaseId;
      expect(accepts(ack)).toBe(true);
      await rename(
        inside(folder, ticket.leaseId + '.json'),
        inside(folder, ticket.leaseId + '.working'),
      );
      await atomicJson(
        inside(
          root,
          'instances',
          instanceId,
          'ShooterGame',
          'Saved',
          'ArkControlGrants',
          ticket.leaseId + '.prepared.json',
        ),
        {
          leaseId: ticket.leaseId,
          supportsGender: pod && operation !== 'outdated pod' ? true : undefined,
        },
      );
      return ack;
    }
    expect(started).toBe(true);
    expect(command).toBe(DINO_GRANT_RCON + (staged ? ' commit ' : ' ') + ticket.leaseId);
    expect(accepts('Server received, But no response!!')).toBe(false);
    expect(accepts(PLAYER_GRANTS_READY + ' ' + randomUUID())).toBe(false);
    const dir = inside(root, 'instances', instanceId, 'ShooterGame', 'Saved', 'ArkControlGrants');
    const request = await readJson(
      inside(dir, ticket.leaseId + (staged ? '.working' : '.json')),
      null,
    );
    expect(request).toMatchObject({
      kind: ticket.kind,
      leaseId: ticket.leaseId,
      steamId: ticket.steamId,
    });
    if (ticket.kind === 'dino') {
      expect(request).toMatchObject({
        blueprint: getDinoGrantSpecies(speciesId)?.blueprint,
        expectedLevel: ticket.level,
        expectedMode: ticket.mode,
      });
      if (pod) {
        expect(request).toHaveProperty('female', operation === 'female pod');
      } else if (isStryder) {
        expect(request).toMatchObject({ mode: ticket.mode, stryderRigs: { head: 3, body: 2 } });
        expect(request).not.toHaveProperty('stats', expect.arrayContaining(['speed']));
      } else {
        expect(request).toHaveProperty('fixedLevel', 2250);
      }
    } else if (ticket.kind === 'materials') {
      expect(request).toMatchObject({
        quantity: 30000,
        items: [{ id: itemId, blueprint: getMaterialGrantItem(itemId)?.blueprint }],
      });
    }
    deliveries++;
    if (staged) {
      expect(accepts('ARK_CONTROL_GRANT_IO_V1 submitted ' + ticket.leaseId)).toBe(true);
      setTimeout(() => void atomicJson(inside(dir, ticket.leaseId + '.receipt.json'), receipt), 35);
      throw new Error('Lost RCON response');
    }
    await atomicJson(inside(dir, ticket.leaseId + '.receipt.json'), receipt);
    const reply = PLAYER_GRANTS_READY + ' ' + ticket.leaseId;
    expect(accepts(reply)).toBe(true);
    return reply;
  };

  try {
    if (staged) {
      const dir = pluginDirectory(root, instanceId, 'ArkControlDinoGrant');
      await atomicJson(inside(dir, 'PluginInfo.json'), { Version: pod ? 9 : 8 });
    }
    if (cancelled) {
      await new DinoGrantRuntime(root, client, new Set(), send).cycle([map]);
      expect(await readdir(folder)).toEqual([]);
      expect(receipts).toEqual([]);
      expect(deliveries).toBe(0);
      expect(started).toBe(false);
      return;
    }
    await expect(new DinoGrantRuntime(root, client, new Set(), send).cycle([map])).rejects.toThrow(
      'connection dropped after delivery',
    );
    await new DinoGrantRuntime(root, client, new Set(), send).cycle([map]);
    const expectedDeliveries = operation.startsWith('outdated') ? 0 : 1;
    expect(deliveries).toBe(expectedDeliveries);
    expect(started).toBe(Boolean(expectedDeliveries));
    expect(receipts).toEqual([receipt, receipt]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
