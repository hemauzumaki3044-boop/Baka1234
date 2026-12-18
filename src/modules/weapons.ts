import type { HitZone, PlayerState, WallObstacle, WeaponId } from '../types/game.ts';
import {
  bearingDegrees,
  distanceMeters,
  findWallHitBetween,
  shortestAngleDiff,
} from '../utils/geometry.ts';

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  shortName: string;
  auto: boolean;
  damage: number;
  rangeMeters: number;
  fireRateMs: number;
  magSize: number;
  startingReserve: number;
  reloadTimeMs: number;
  recoilKick: number;
  spreadPerShot: number;
  baseSpread: number;
  zoomScale: number;
  sound: 'gunshot' | 'rifle' | 'sniper';
}

export const WEAPON_SPECS: Record<WeaponId, WeaponSpec> = {
  pistol: {
    id: 'pistol',
    name: 'P92 Tactical Pistol',
    shortName: 'Pistol',
    auto: false,
    damage: 24,
    rangeMeters: 30,
    fireRateMs: 260,
    magSize: 12,
    startingReserve: 48,
    reloadTimeMs: 1600,
    recoilKick: 6,
    spreadPerShot: 5,
    baseSpread: 8,
    zoomScale: 1,
    sound: 'gunshot',
  },
  rifle: {
    id: 'rifle',
    name: 'M416 Assault Rifle',
    shortName: 'Rifle',
    auto: true,
    damage: 28,
    rangeMeters: 60,
    fireRateMs: 135,
    magSize: 30,
    startingReserve: 90,
    reloadTimeMs: 2000,
    recoilKick: 8.5,
    spreadPerShot: 4.5,
    baseSpread: 11,
    zoomScale: 1.12,
    sound: 'rifle',
  },
  sniper: {
    id: 'sniper',
    name: 'AWM Marksman Sniper',
    shortName: 'Sniper',
    auto: false,
    damage: 78,
    rangeMeters: 120,
    fireRateMs: 1100,
    magSize: 5,
    startingReserve: 15,
    reloadTimeMs: 2300,
    recoilKick: 18,
    spreadPerShot: 14,
    baseSpread: 4,
    zoomScale: 2.15,
    sound: 'sniper',
  },
};

export interface WeaponInventorySlot {
  unlocked: boolean;
  mag: number;
  reserve: number;
}

export type WeaponInventory = Record<WeaponId, WeaponInventorySlot>;

export function createInitialWeaponInventory(): WeaponInventory {
  return {
    pistol: {
      unlocked: true,
      mag: WEAPON_SPECS.pistol.magSize,
      reserve: WEAPON_SPECS.pistol.startingReserve,
    },
    rifle: {
      unlocked: true,
      mag: WEAPON_SPECS.rifle.magSize,
      reserve: WEAPON_SPECS.rifle.startingReserve,
    },
    sniper: {
      unlocked: true,
      mag: WEAPON_SPECS.sniper.magSize,
      reserve: WEAPON_SPECS.sniper.startingReserve,
    },
  };
}

export function resolveHitZone(
  aimNormY: number,
  targetY: number,
  targetH: number
): HitZone {
  if (targetH <= 0) return 'body';
  const relY = (aimNormY - targetY) / targetH;
  if (relY <= 0.25) return 'head';
  if (relY >= 0.68) return 'legs';
  return 'body';
}

export function computeWeaponDamage(opts: {
  weapon: WeaponId;
  hitZone: HitZone;
  armorLevel: 0 | 1 | 2 | 3;
  helmetLevel: 0 | 1 | 2 | 3;
}): number {
  const base = WEAPON_SPECS[opts.weapon]?.damage ?? 25;
  const zoneMult =
    opts.hitZone === 'head' ? 2.0 : opts.hitZone === 'legs' ? 0.6 : 1.0;

  const mitigationTable = [0, 0.2, 0.35, 0.5];
  const gearLevel =
    opts.hitZone === 'head' ? opts.helmetLevel : opts.armorLevel;
  const mitigation = mitigationTable[gearLevel] ?? 0;

  return Math.max(4, Math.round(base * zoneMult * (1 - mitigation)));
}

export function getWeaponDisplayLabel(weapon: WeaponId): string {
  return WEAPON_SPECS[weapon]?.shortName ?? 'Rifle';
}

export function computeAimToleranceDeg(opts: {
  distanceM: number;
  targetCrouched: boolean;
  shooterAccuracyM: number;
  targetAccuracyM: number;
  weapon: WeaponId;
  scoped?: boolean;
  aimAssist?: boolean;
}): number {
  const hitRadius = opts.targetCrouched ? 0.8 : 1.5;
  const gpsErrorMargin = Math.min(
    4,
    (Math.max(1, opts.shooterAccuracyM) + Math.max(1, opts.targetAccuracyM)) / 3
  );
  const coneRad = Math.atan((hitRadius + gpsErrorMargin) / Math.max(1, opts.distanceM));
  let tolerance = Math.max(6, (coneRad * 180) / Math.PI);

  if (opts.weapon === 'sniper' && opts.scoped) {
    tolerance = Math.max(3, tolerance * 0.55);
  }
  if (opts.aimAssist) {
    tolerance *= 1.45;
  }
  return tolerance;
}

export interface GpsShotEvaluation {
  target: PlayerState | null;
  distanceM: number;
  bearingDeg: number;
  angleDiffDeg: number;
  toleranceDeg: number;
  hitZone: HitZone;
  blocked: boolean;
  reason: string;
  damage: number;
  impactLat: number | null;
  impactLng: number | null;
}

export function evaluateGpsShot(opts: {
  shooter: PlayerState;
  shooterLat: number;
  shooterLng: number;
  headingDeg: number;
  weapon: WeaponId;
  scoped?: boolean;
  aimAssist?: boolean;
  candidates: PlayerState[];
  walls: WallObstacle[];
}): GpsShotEvaluation {
  const spec = WEAPON_SPECS[opts.weapon];
  let bestTarget: PlayerState | null = null;
  let bestDist = Infinity;
  let bestBearing = opts.headingDeg;
  let bestDiff = 180;
  let bestTolerance = 6;

  for (const enemy of opts.candidates) {
    // Friendly fire is ALWAYS OFF
    if (
      enemy.id === opts.shooter.id ||
      enemy.team === opts.shooter.team ||
      !enemy.alive ||
      enemy.lat == null ||
      enemy.lng == null
    ) {
      continue;
    }

    const d = distanceMeters(
      opts.shooterLat,
      opts.shooterLng,
      enemy.lat,
      enemy.lng
    );
    if (d > spec.rangeMeters) continue;

    const b = bearingDegrees(
      opts.shooterLat,
      opts.shooterLng,
      enemy.lat,
      enemy.lng
    );
    const diff = Math.abs(shortestAngleDiff(b, opts.headingDeg));
    const tol = computeAimToleranceDeg({
      distanceM: d,
      targetCrouched: enemy.crouched,
      shooterAccuracyM: opts.shooter.accuracy ?? 8,
      targetAccuracyM: enemy.accuracy ?? 8,
      weapon: opts.weapon,
      scoped: opts.scoped,
      aimAssist: opts.aimAssist,
    });

    if (diff <= tol && d < bestDist) {
      bestDist = d;
      bestTarget = enemy;
      bestBearing = b;
      bestDiff = diff;
      bestTolerance = tol;
    }
  }

  if (!bestTarget || bestTarget.lat == null || bestTarget.lng == null) {
    return {
      target: null,
      distanceM: spec.rangeMeters,
      bearingDeg: opts.headingDeg,
      angleDiffDeg: 0,
      toleranceDeg: 6,
      hitZone: 'body',
      blocked: false,
      reason: 'MISSED',
      damage: 0,
      impactLat: null,
      impactLng: null,
    };
  }

  const wallHit = findWallHitBetween(
    opts.shooterLat,
    opts.shooterLng,
    bestTarget.lat,
    bestTarget.lng,
    opts.walls
  );

  if (wallHit) {
    return {
      target: bestTarget,
      distanceM: bestDist,
      bearingDeg: bestBearing,
      angleDiffDeg: bestDiff,
      toleranceDeg: bestTolerance,
      hitZone: 'body',
      blocked: true,
      reason: 'SHOT BLOCKED BY WALL',
      damage: 0,
      impactLat: wallHit.hitPoint[0],
      impactLng: wallHit.hitPoint[1],
    };
  }

  // Headshot if crosshair center is tightly aligned (<= 28% of aim cone)
  const hitZone: HitZone =
    bestDiff <= Math.max(2.2, bestTolerance * 0.28) ? 'head' : 'body';
  const damage = computeWeaponDamage({
    weapon: opts.weapon,
    hitZone,
    armorLevel: bestTarget.armorLevel,
    helmetLevel: bestTarget.helmetLevel,
  });

  return {
    target: bestTarget,
    distanceM: bestDist,
    bearingDeg: bestBearing,
    angleDiffDeg: bestDiff,
    toleranceDeg: bestTolerance,
    hitZone,
    blocked: false,
    reason: hitZone === 'head' ? 'HEADSHOT' : 'ENEMY HIT',
    damage,
    impactLat: bestTarget.lat,
    impactLng: bestTarget.lng,
  };
}
