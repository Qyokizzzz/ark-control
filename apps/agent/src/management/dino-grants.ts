import { unlink } from 'node:fs/promises';
import {
  DINO_GRANT_PLUGIN,
  DINO_GRANT_RCON,
  PLAYER_GRANTS_READY,
  dinoStatKeys,
  getDinoGrantSpecies,
  getMaterialGrantItem,
  playerGrantReceiptSchema,
  playerGrantTicketSchema,
} from '@ark-control/common';
import type { AgentInstance, PlayerGrantReceipt, PlayerGrantTicket } from '@ark-control/common';
import { z } from 'zod';
import type { AgentClient } from '@/client';
import { atomicJson, ensureSafeParent, inside, readJson } from '@/files';
import { rcon } from '@/rcon';

const receiptsSchema = z.record(z.uuid(), playerGrantReceiptSchema);
const send = (job: PlayerGrantTicket, command: string, accepts: (reply: string) => boolean) =>
  rcon(
    job.rconPort,
    job.rconPassword,
    command,
    command === DINO_GRANT_RCON ? 10000 : 30000,
    accepts,
  );

function nativeRequest(job: PlayerGrantTicket) {
  const base = {
    kind: job.kind,
    leaseId: job.leaseId,
    steamId: job.steamId,
    expiresAt: Date.now() + 60000,
  };
  if (job.kind === 'materials' || job.kind === 'materials-info') {
    return {
      ...base,
      items: job.itemIds.map((id) => {
        const { blueprint, assetName } = getMaterialGrantItem(id)!;
        return { id, blueprint, assetName };
      }),
      quantity: job.kind === 'materials' ? job.quantity : undefined,
    };
  }
  const species = getDinoGrantSpecies(job.speciesId)!;
  return {
    ...base,
    blueprint: species.blueprint,
    grantable: species.standardGrant, // Compatibility with the previous v2 DLL.
    fixedLevel: species.fixedLevel,
    speciesMax: species.speciesMax,
    reservedLevels: species.reservedLevels,
    mode: species.mode,
    stats: dinoStatKeys.filter((stat) => species.stats.includes(stat)),
    expectedMode: job.kind === 'dino' ? job.mode : undefined,
    points: job.kind === 'dino' ? dinoStatKeys.map((stat) => job.stats[stat]) : undefined,
  };
}

export class DinoGrantRuntime {
  private busy = false;
  private lastPoll = 0;
  private receipts: Record<string, PlayerGrantReceipt> | null = null;
  private readonly journal: string;

  constructor(
    private readonly root: string,
    private readonly client: Pick<AgentClient, 'request'>,
    private readonly activeMaps: Set<string>,
    private readonly requestRcon: typeof send = send,
  ) {
    this.journal = inside(root, 'dino-grant-receipts.json');
  }

  private async flushReceipts() {
    if (!this.receipts) return;
    for (const [id, receipt] of Object.entries(this.receipts)) {
      await this.client.request('/dino-grants/' + id + '/complete', receipt);
      delete this.receipts[id];
      await atomicJson(this.journal, this.receipts);
    }
  }

  private async deliver(job: PlayerGrantTicket): Promise<PlayerGrantReceipt | null> {
    const { leaseId } = job;
    const unavailable = { leaseId, outcome: 'plugin-unavailable' } as const;
    const ready = await this.requestRcon(
      job,
      DINO_GRANT_RCON,
      (reply) => reply.trim() === PLAYER_GRANTS_READY,
    ).catch(() => '');
    if (ready.trim() !== PLAYER_GRANTS_READY) return unavailable;
    const folder = ['instances', job.instanceId, 'ShooterGame', 'Saved', 'ArkControlGrants'];
    const requestPath = inside(this.root, ...folder, leaseId + '.json');
    const receiptPath = inside(this.root, ...folder, leaseId + '.receipt.json');
    await ensureSafeParent(this.root, requestPath);
    await atomicJson(requestPath, nativeRequest(job));
    try {
      const { started } = await this.client.request<{ started: boolean }>(
        '/dino-grants/' + job.id + '/start',
        { leaseId },
      );
      if (!started) return null;
      const tag = PLAYER_GRANTS_READY + ' ' + leaseId;
      await this.requestRcon(
        job,
        DINO_GRANT_RCON + ' ' + leaseId,
        (reply) => reply.trim() === tag,
      ).catch(() => '');
      const receipt = playerGrantReceiptSchema.safeParse(await readJson(receiptPath, null));
      if (receipt.success && receipt.data.leaseId === leaseId) return receipt.data;
      return { leaseId, outcome: 'uncertain' };
    } finally {
      await unlink(requestPath).catch(() => undefined);
    }
  }

  async cycle(instances: AgentInstance[]) {
    if (process.platform !== 'win32' || this.busy || Date.now() - this.lastPoll < 5000) return;
    this.busy = true;
    this.lastPoll = Date.now();
    try {
      this.receipts ??= receiptsSchema.parse(await readJson(this.journal, {}));
      await this.flushReceipts();
      const instanceIds = instances
        .filter(
          (instance) =>
            instance.status === 'running' &&
            instance.plugins?.installed.includes(DINO_GRANT_PLUGIN) &&
            !this.activeMaps.has(instance.id),
        )
        .map(({ id }) => id);
      if (!instanceIds.length) return;
      const ticket = await this.client.request<unknown>('/dino-grants/poll', { instanceIds });
      if (!ticket) return;
      const job = playerGrantTicketSchema.parse(ticket);
      if (!instanceIds.includes(job.instanceId) || this.activeMaps.has(job.instanceId)) return;
      this.activeMaps.add(job.instanceId);
      try {
        const receipt = await this.deliver(job);
        if (receipt) {
          this.receipts[job.id] = receipt;
          await atomicJson(this.journal, this.receipts);
          if (receipt.outcome !== 'uncertain')
            await unlink(
              inside(
                this.root,
                'instances',
                job.instanceId,
                'ShooterGame',
                'Saved',
                'ArkControlGrants',
                job.leaseId + '.receipt.json',
              ),
            ).catch(() => undefined);
        }
      } finally {
        this.activeMaps.delete(job.instanceId);
      }
      await this.flushReceipts();
    } finally {
      this.busy = false;
    }
  }
}
