import { unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  DINO_GRANT_PLUGIN,
  DINO_GRANT_RCON,
  DINO_GRANT_RULES_RCON,
  DINO_GRANT_RULES_READY,
  PLAYER_GRANTS_READY,
  STRYDER_RIGS_RCON,
  STRYDER_RIGS_READY,
  STRYDER_SPECIES_ID,
  dinoStatKeys,
  getDinoGrantSpecies,
  getMaterialGrantItem,
  needsUpdatedSoulGrant,
  playerGrantReceiptSchema,
  playerGrantTicketSchema,
} from '@ark-control/common';
import type { AgentInstance, PlayerGrantReceipt, PlayerGrantTicket } from '@ark-control/common';
import { z } from 'zod';
import type { AgentClient } from '@/client';
import { atomicJson, ensureSafeParent, inside, readJson } from '@/files';
import { rcon } from '@/rcon';
import { supportsBackgroundIO } from './plugin-protocol';

const receiptsSchema = z.record(z.uuid(), playerGrantReceiptSchema);
// The DLL publishes complete files by rename. Never repeat the game mutation when a
// response is late. A transport acknowledgement alone is not proof of delivery.
async function waitForFile(path: string, leaseId: string, timeoutMs: number) {
  const started = performance.now();
  for (let ms = 15; ; ms = Math.min(ms * 2, 250)) {
    const value = await readJson<{ leaseId?: string; supportsGender?: boolean } | null>(path, null);
    if (value) return value.leaseId === leaseId ? value : null;
    if (performance.now() - started >= timeoutMs) return null;
    await delay(ms);
  }
}
const send = (job: PlayerGrantTicket, command: string, accepts: (reply: string) => boolean) =>
  rcon(
    job.rconPort,
    job.rconPassword,
    command,
    command.includes(job.leaseId) ? 30000 : 10000,
    accepts,
  );

function nativeRequest(job: PlayerGrantTicket) {
  const base = {
    kind: job.kind,
    leaseId: job.leaseId,
    steamId: job.steamId,
    expiresAt: Date.now() + 60000,
  };
  if (job.kind === 'dino-map-info') return base;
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
    // Jobs queued before soul delivery still carry their original delivery mode.
    mode:
      job.kind === 'dino' && species.id === STRYDER_SPECIES_ID
        ? (job.mode ?? species.mode)
        : species.mode,
    stats: dinoStatKeys.filter(
      (stat) =>
        species.stats.includes(stat) &&
        (stat !== 'speed' || (job.kind === 'dino' && job.stats.speed > 0)),
    ),
    stryderRigs: job.kind === 'dino' ? job.stryderRigs : undefined,
    female: job.kind === 'dino' ? job.female : undefined,
    expectedMode: job.kind === 'dino' ? job.mode : undefined,
    expectedLevel: job.kind === 'dino' ? job.level : undefined,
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
    const usesNewRules =
      job.kind === 'dino-map-info' ||
      (job.kind === 'dino-info' && needsUpdatedSoulGrant(job.speciesId)) ||
      (job.kind === 'dino' && job.mode === 'soul' && needsUpdatedSoulGrant(job.speciesId));
    const usesStryderRigs =
      (job.kind === 'dino-info' && job.speciesId === STRYDER_SPECIES_ID) ||
      (job.kind === 'dino' &&
        job.speciesId === STRYDER_SPECIES_ID &&
        (job.mode === 'soul' || Boolean(job.stryderRigs)));
    const readyTag = usesStryderRigs
      ? STRYDER_RIGS_READY
      : usesNewRules
        ? DINO_GRANT_RULES_READY
        : PLAYER_GRANTS_READY;
    const staged = await supportsBackgroundIO(this.root, job.instanceId, DINO_GRANT_PLUGIN);
    const genderRequested = job.kind === 'dino' && job.female !== undefined;
    const outdated = { leaseId, outcome: 'gender-plugin-outdated' } as const;
    if (genderRequested && !staged) return outdated;
    if (!staged) {
      const ready = await this.requestRcon(
        job,
        usesStryderRigs
          ? STRYDER_RIGS_RCON
          : usesNewRules
            ? DINO_GRANT_RULES_RCON
            : DINO_GRANT_RCON,
        (reply) => reply.trim() === readyTag,
      ).catch(() => '');
      if (ready.trim() !== readyTag) return unavailable;
    }
    const folder = ['instances', job.instanceId, 'ShooterGame', 'Saved', 'ArkControlGrants'];
    const requestPath = inside(this.root, ...folder, leaseId + '.json');
    const receiptPath = inside(this.root, ...folder, leaseId + '.receipt.json');
    const marker = inside(this.root, ...folder, leaseId + '.prepared.json');
    await ensureSafeParent(this.root, requestPath);
    await atomicJson(requestPath, nativeRequest(job));
    let prepared = false;
    let submitted = false;
    try {
      if (staged) {
        const ack = 'ARK_CONTROL_GRANT_IO_V1 preparing ' + leaseId;
        const answer = await this.requestRcon(
          job,
          DINO_GRANT_RCON + ' prepare ' + leaseId,
          (text) =>
            text.trim() === ack || text.trim() === 'ARK_CONTROL_GRANT_IO_V1 busy ' + leaseId,
        ).catch(() => '');
        if (answer.trim() !== ack) return unavailable;
        const ready = await waitForFile(marker, leaseId, 5000);
        if (!ready) return unavailable;
        prepared = true;
        // v8 accepts the same prepare command but silently ignores the gender field.
        if (genderRequested && ready.supportsGender !== true) return outdated;
      }
      const { started } = await this.client.request<{ started: boolean }>(
        '/dino-grants/' + job.id + '/start',
        { leaseId },
      );
      if (!started) return null;
      const tag =
        (staged ? 'ARK_CONTROL_GRANT_IO_V1 submitted' : PLAYER_GRANTS_READY) + ' ' + leaseId;
      submitted = true;
      await this.requestRcon(
        job,
        DINO_GRANT_RCON + (staged ? ' commit ' : ' ') + leaseId,
        (reply) => reply.trim() === tag,
      ).catch(() => '');
      const receipt = playerGrantReceiptSchema.safeParse(
        staged ? await waitForFile(receiptPath, leaseId, 5000) : await readJson(receiptPath, null),
      );
      if (receipt.success && receipt.data.leaseId === leaseId) return receipt.data;
      return { leaseId, outcome: 'uncertain' };
    } finally {
      await unlink(requestPath).catch(() => undefined);
      if (staged) {
        await unlink(marker).catch(() => undefined);
        if (prepared && !submitted)
          await unlink(inside(this.root, ...folder, leaseId + '.working')).catch(() => undefined);
      }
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
