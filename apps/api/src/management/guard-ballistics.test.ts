import { describe, expect, it } from 'vitest';
import type { BallisticsEntry, PlayerIdentity } from '@ark-control/common';
import { inspectBallistics } from './guard-ballistics';

const shooter: PlayerIdentity = {
  steamId: '76561198000000001',
  steamName: 'One',
  gameName: '射手',
};
const victim: PlayerIdentity = { steamId: '76561198000000002', steamName: 'Two', gameName: '目标' };

function samples(count: number, missed = -1) {
  const entries: (BallisticsEntry & { instanceId: string })[] = [];
  for (let i = 0; i < count; i++) {
    const shot = {
      id: 'shot-' + i,
      at: new Date(i * 200).toISOString(),
      stream: 'ballistics' as const,
      player: shooter,
      position: [i * 10, i * 15, 0] as [number, number, number],
      aim: [0, i * 10, 0] as [number, number, number],
      weapon: 'Rifle',
      instanceId: 'island',
    };
    entries.push({ ...shot, kind: 'shot' });
    const yaw = (i * 10 * Math.PI) / 180;
    if (i !== missed)
      entries.push({
        ...shot,
        id: 'hit-' + i,
        shotId: shot.id,
        kind: 'hit',
        target: victim,
        bone: 'head',
        targetPosition: [
          shot.position[0] + 900 * Math.cos(yaw),
          shot.position[1] + 900 * Math.sin(yaw),
          0,
        ],
        damage: 50,
      });
  }
  return entries;
}

describe('ballistics observations', () => {
  it('flags consecutive tracking across moving positions with confirmed hits', () => {
    const result = inspectBallistics(samples(5).reverse());
    expect(result).toMatchObject({ recordedShots: 5, confirmedHitShots: 5, unpairedHits: 0 });
    expect(result.signals).toEqual([
      { id: 'hit-4', reason: '高相对角速度下持续命中同一骨骼', sampleCount: 5 },
    ]);
  });

  it('breaks the streak on a miss and counts each shot only once', () => {
    const entries = samples(6, 2);
    const pellet = entries.find((event) => event.kind === 'hit')!;
    const result = inspectBallistics([...entries, { ...pellet, id: 'extra-pellet' }]);
    expect(result).toMatchObject({ recordedShots: 6, confirmedHitShots: 5, signals: [] });
  });

  it('keeps hits with missing or cross-map shot identifiers visible without correlating them', () => {
    const entries = samples(5).map((event) =>
      event.kind === 'hit' ? { ...event, instanceId: 'center' } : event,
    );
    expect(inspectBallistics(entries)).toMatchObject({
      confirmedHitShots: 0,
      unpairedHits: 5,
      signals: [],
    });
  });

  it('checks both players moved quickly before flagging repeated switch-to-hit samples', () => {
    const sequence = (moves: boolean) =>
      samples(3).map((event) => {
        const index = Math.round(Date.parse(event.at) / 200);
        const offset = moves ? index * 200 : 0;
        const position: [number, number, number] = [offset, 0, 0];
        const weapon = index % 2 ? 'Pistol' : 'Rifle';
        if (event.kind === 'hit')
          return {
            ...event,
            position,
            weapon,
            targetPosition: [offset + 2000, 0, 0] as [number, number, number],
          };
        return { ...event, position, weapon, switchMs: 160 };
      });
    expect(inspectBallistics(sequence(true)).signals[0]?.reason).toContain('双方快速移动');
    expect(inspectBallistics(sequence(false)).signals).toEqual([]);
  });
});
