import type { BallisticsAnalysis, BallisticsEntry } from '@ark-control/common';

type Point = [number, number, number];
type Hit = Extract<BallisticsEntry, { kind: 'hit' }>;
const degrees = Math.PI / 180;
const delta = (first: Point, second: Point): Point => [
  second[0] - first[0],
  second[1] - first[1],
  second[2] - first[2],
];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function angle(a: Point, b: Point) {
  const scaled = Math.hypot(...a) * Math.hypot(...b);
  return scaled ? Math.acos(Math.max(-1, Math.min(1, dot(a, b) / scaled))) / degrees : 0;
}
function heading([pitch, yaw]: Point): Point {
  const horizontal = Math.cos(pitch * degrees);
  return [
    horizontal * Math.cos(yaw * degrees),
    horizontal * Math.sin(yaw * degrees),
    Math.sin(pitch * degrees),
  ];
}

export function inspectBallistics(
  entries: (BallisticsEntry & { instanceId?: string })[],
): BallisticsAnalysis {
  const chronological = (a: BallisticsEntry, b: BallisticsEntry) => a.at.localeCompare(b.at);
  const byShooter = new Map<string, number>();
  const shots = new Map<
    string,
    { entry: BallisticsEntry; instanceId?: string; sequence: number }
  >();
  for (const row of entries.filter((entry) => entry.kind === 'shot').sort(chronological)) {
    const key = JSON.stringify([row.instanceId, row.player.steamId]);
    const sequence = (byShooter.get(key) ?? 0) + 1;
    byShooter.set(key, sequence);
    shots.set(row.shotId ?? row.id, { entry: row, sequence, instanceId: row.instanceId });
  }
  const hits = entries.filter(
    (entry): entry is Hit & { instanceId?: string } => entry.kind === 'hit',
  );
  const ordered = hits.sort(chronological);
  const byPair = new Map<
    string,
    { previous: Hit; sequence: number; streak: number; tracked: number }
  >();
  const matching = new Set<string>();
  const signals: BallisticsAnalysis['signals'] = [];
  const reacquired = new Map<string, { previous: Hit; count: number }>();
  let unpairedHits = 0;

  for (const hit of ordered) {
    const shot = hit.shotId && shots.get(hit.shotId);
    if (
      !shot ||
      shot.instanceId !== hit.instanceId ||
      shot.entry.player.steamId !== hit.player.steamId ||
      shot.entry.weapon !== hit.weapon
    ) {
      unpairedHits++;
      continue;
    }
    const counted = matching.has(hit.shotId!);
    matching.add(hit.shotId!);
    if (counted || !hit.bone) continue;
    const pair = JSON.stringify([hit.instanceId, hit.player.steamId, hit.target.steamId]);
    const prior = byPair.get(pair);
    const at = Date.parse(hit.at);
    const interval = prior ? at - Date.parse(prior.previous.at) : 0;
    const uninterrupted =
      prior &&
      prior.sequence + 1 === shot.sequence &&
      interval >= 30 &&
      interval <= 1200 &&
      prior.previous.bone === hit.bone &&
      prior.previous.weapon === hit.weapon;
    const run = uninterrupted
      ? prior
      : { previous: hit, sequence: shot.sequence, streak: 0, tracked: 0 };
    if (uninterrupted) {
      const from = delta(prior.previous.position, prior.previous.targetPosition);
      const to = delta(hit.position, hit.targetPosition);
      const moved = angle(from, to);
      const turn = angle(heading(prior.previous.aim), heading(hit.aim));
      const aimError = angle(
        heading(hit.aim),
        hit.hitPoint ? delta(hit.position, hit.hitPoint) : to,
      );
      if (
        moved / (interval / 1000) >= 40 &&
        aimError <= 12 &&
        Math.abs(turn - moved) <= Math.max(3, moved * 0.3)
      )
        run.tracked++;
    }
    run.previous = hit;
    run.sequence = shot.sequence;
    run.streak++;
    byPair.set(pair, run);
    if (run.streak >= 5 && run.tracked >= 3 && (run.streak === 5 || run.tracked === 3))
      signals.push({
        id: hit.id,
        reason: '高相对角速度下持续命中同一骨骼',
        sampleCount: run.streak,
      });

    if (shot.entry.switchMs != null && shot.entry.switchMs <= 450) {
      const old = reacquired.get(pair);
      const seconds = old ? (at - Date.parse(old.previous.at)) / 1000 : 0;
      const following =
        old &&
        seconds >= 0.1 &&
        seconds <= 5 &&
        old.previous.bone === hit.bone &&
        old.previous.weapon !== hit.weapon &&
        Math.hypot(...delta(old.previous.position, hit.position)) / seconds >= 400 &&
        Math.hypot(...delta(old.previous.targetPosition, hit.targetPosition)) / seconds >= 400;
      const count = following ? old.count + 1 : 1;
      reacquired.set(pair, { previous: hit, count });
      if (count === 3)
        signals.push({
          id: hit.id,
          reason: '双方快速移动时多次换枪后命中同一骨骼',
          sampleCount: count,
        });
    }
  }
  return {
    recordedShots: shots.size,
    confirmedHitShots: matching.size,
    unpairedHits,
    blockedShots: entries.filter((entry) => entry.kind === 'blocked').length,
    signals,
  };
}
