import type { SafeZoneState } from '../types/game.ts';

export interface ZonePhaseSpec {
  phase: number;
  durationSec: number;
  targetRadiusMeters: number;
  damagePerSec: number;
}

export const ZONE_PHASES: ZonePhaseSpec[] = [
  { phase: 1, durationSec: 50, targetRadiusMeters: 220, damagePerSec: 2 },
  { phase: 2, durationSec: 45, targetRadiusMeters: 145, damagePerSec: 4 },
  { phase: 3, durationSec: 40, targetRadiusMeters: 80, damagePerSec: 7 },
  { phase: 4, durationSec: 35, targetRadiusMeters: 30, damagePerSec: 12 },
];

export function createInitialSafeZone(
  centerLat: number,
  centerLng: number
): SafeZoneState {
  const nextOffsetLat = (Math.random() - 0.5) * 0.00025;
  const nextOffsetLng = (Math.random() - 0.5) * 0.00025;
  return {
    centerLat,
    centerLng,
    radiusMeters: ZONE_PHASES[0].targetRadiusMeters,
    nextCenterLat: centerLat + nextOffsetLat,
    nextCenterLng: centerLng + nextOffsetLng,
    nextRadiusMeters: ZONE_PHASES[1].targetRadiusMeters,
    shrinkTimer: ZONE_PHASES[0].durationSec,
    phase: 1,
  };
}

export function stepSafeZone(zone: SafeZoneState): {
  nextZone: SafeZoneState;
  justWarned30s: boolean;
  justShrunk: boolean;
} {
  let shrinkTimer = zone.shrinkTimer - 1;
  let phase = zone.phase;
  let centerLat = zone.centerLat;
  let centerLng = zone.centerLng;
  let radiusMeters = zone.radiusMeters;
  let nextCenterLat = zone.nextCenterLat;
  let nextCenterLng = zone.nextCenterLng;
  let nextRadiusMeters = zone.nextRadiusMeters;
  let justShrunk = false;

  const justWarned30s = shrinkTimer === 30;

  if (shrinkTimer <= 0) {
    justShrunk = true;
    const nextPhaseIndex = Math.min(ZONE_PHASES.length - 1, phase);
    const nextSpec = ZONE_PHASES[nextPhaseIndex];

    centerLat = nextCenterLat;
    centerLng = nextCenterLng;
    radiusMeters = nextRadiusMeters;

    phase = Math.min(4, phase + 1);
    const futureSpec =
      ZONE_PHASES[Math.min(ZONE_PHASES.length - 1, phase)];

    const jitterScale = phase >= 4 ? 0.00005 : 0.00018;
    nextCenterLat = centerLat + (Math.random() - 0.5) * jitterScale;
    nextCenterLng = centerLng + (Math.random() - 0.5) * jitterScale;
    nextRadiusMeters =
      phase >= 4 ? 18 : futureSpec.targetRadiusMeters;
    shrinkTimer = nextSpec.durationSec;
  }

  return {
    nextZone: {
      centerLat,
      centerLng,
      radiusMeters,
      nextCenterLat,
      nextCenterLng,
      nextRadiusMeters,
      shrinkTimer,
      phase,
    },
    justWarned30s,
    justShrunk,
  };
}

export function getZoneDamagePerSecond(phase: number): number {
  const idx = Math.max(0, Math.min(ZONE_PHASES.length - 1, phase - 1));
  return ZONE_PHASES[idx].damagePerSec;
}
