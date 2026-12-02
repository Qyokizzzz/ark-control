import {
  DINO_GRANT_PLUGIN,
  DINO_GRANT_RCON,
  DINO_GRANT_READY,
  dinoGrantOutcomeSchema,
  dinoGrantReceiptSchema,
  dinoGrantTicketSchema,
  dinoStatKeys,
  getDinoGrantSpecies,
} from '@ark-control/common';
import type { AgentInstance, DinoGrantReceipt, DinoGrantTicket } from '@ark-control/common';
import { z } from 'zod';
import type { AgentClient } from '@/client';
import { atomicJson, inside, readJson } from '@/files';
import { rcon } from '@/rcon';

const receiptsSchema = z.record(z.uuid(), dinoGrantReceiptSchema);
const replyOutcome = (job: DinoGrantTicket, reply: string) => {
  const [tag, leaseId, result, extra] = reply.trim().split(/\s+/);
  const outcome = dinoGrantOutcomeSchema.safeParse(result);
  return tag === DINO_GRANT_READY &&
    leaseId === job.leaseId &&
    outcome.success &&
    extra === undefined
    ? outcome.data
    : undefined;
};
const send = (job: DinoGrantTicket, command: string, accepts: (reply: string) => boolean) =>
  rcon(job.rconPort, job.rconPassword, command, 10000, accepts);

export class DinoGrantRuntime {
  private busy = false;
  private lastPoll = 0;
  private receipts: Record<string, DinoGrantReceipt> | null = null;
  private readonly journal: string;

  constructor(
    root: string,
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

  private async deliver(job: DinoGrantTicket): Promise<DinoGrantReceipt | null> {
    const species = getDinoGrantSpecies(job.speciesId)!;
    const payload = [
      DINO_GRANT_RCON,
      job.leaseId,
      job.steamId,
      species.blueprint,
      job.levelCap,
      ...dinoStatKeys.map((stat) => job.stats[stat]),
    ].join(' ');
    const ready = await this.requestRcon(
      job,
      DINO_GRANT_RCON,
      (reply) => reply === DINO_GRANT_READY,
    ).catch(() => '');
    if (ready.trim() !== DINO_GRANT_READY)
      return { leaseId: job.leaseId, outcome: 'plugin-unavailable' };
    const { started } = await this.client.request<{ started: boolean }>(
      '/dino-grants/' + job.id + '/start',
      {
        leaseId: job.leaseId,
      },
    );
    if (!started) return null;
    const reply = await this.requestRcon(job, payload, (reply) => !!replyOutcome(job, reply)).catch(
      () => '',
    );
    return {
      leaseId: job.leaseId,
      outcome: replyOutcome(job, reply) ?? 'uncertain',
    };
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
      const job = dinoGrantTicketSchema.parse(ticket);
      if (!instanceIds.includes(job.instanceId) || this.activeMaps.has(job.instanceId)) return;
      this.activeMaps.add(job.instanceId);
      try {
        const receipt = await this.deliver(job);
        if (receipt) {
          this.receipts[job.id] = receipt;
          await atomicJson(this.journal, this.receipts);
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
