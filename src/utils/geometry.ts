import type { WallObstacle } from '../types/game.ts';

export function distanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function bearingDegrees(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dLam = ((lng2 - lng1) * Math.PI) / 180;
  const y = Math.sin(dLam) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
  const theta = Math.atan2(y, x);
  return ((theta * 180) / Math.PI + 360) % 360;
}

export function shortestAngleDiff(targetDeg: number, currentDeg: number): number {
  return ((targetDeg - currentDeg + 540) % 360) - 180;
}

export function destinationPoint(
  lat: number,
  lng: number,
  bearingDeg: number,
  distMeters: number
): [number, number] {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (Math.cos(rad) * distMeters) / 111320;
  const dLng =
    (Math.sin(rad) * distMeters) /
    (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return [lat + dLat, lng + dLng];
}

function orientation(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): number {
  const val = (by - ay) * (cx - bx) - (bx - ax) * (cy - by);
  if (Math.abs(val) < 1e-12) return 0;
  return val > 0 ? 1 : 2;
}

function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): boolean {
  return (
    bx <= Math.max(ax, cx) + 1e-12 &&
    bx >= Math.min(ax, cx) - 1e-12 &&
    by <= Math.max(ay, cy) + 1e-12 &&
    by >= Math.min(ay, cy) - 1e-12
  );
}

export function segmentsIntersect(
  a1: [number, number],
  a2: [number, number],
  b1: [number, number],
  b2: [number, number]
): boolean {
  const o1 = orientation(a1[0], a1[1], a2[0], a2[1], b1[0], b1[1]);
  const o2 = orientation(a1[0], a1[1], a2[0], a2[1], b2[0], b2[1]);
  const o3 = orientation(b1[0], b1[1], b2[0], b2[1], a1[0], a1[1]);
  const o4 = orientation(b1[0], b1[1], b2[0], b2[1], a2[0], a2[1]);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a1[0], a1[1], b1[0], b1[1], a2[0], a2[1])) return true;
  if (o2 === 0 && onSegment(a1[0], a1[1], b2[0], b2[1], a2[0], a2[1])) return true;
  if (o3 === 0 && onSegment(b1[0], b1[1], a1[0], a1[1], b2[0], b2[1])) return true;
  if (o4 === 0 && onSegment(b1[0], b1[1], a2[0], a2[1], b2[0], b2[1])) return true;
  return false;
}

export function segmentIntersectionPoint(
  a1: [number, number],
  a2: [number, number],
  b1: [number, number],
  b2: [number, number]
): [number, number] | null {
  const denom =
    (a1[0] - a2[0]) * (b1[1] - b2[1]) - (a1[1] - a2[1]) * (b1[0] - b2[0]);
  if (Math.abs(denom) < 1e-12) return null;
  const t =
    ((a1[0] - b1[0]) * (b1[1] - b2[1]) - (a1[1] - b1[1]) * (b1[0] - b2[0])) /
    denom;
  const u =
    -((a1[0] - a2[0]) * (a1[1] - b1[1]) - (a1[1] - a2[1]) * (a1[0] - b1[0])) /
    denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return [a1[0] + t * (a2[0] - a1[0]), a1[1] + t * (a2[1] - a1[1])];
  }
  return null;
}

export function findWallHitBetween(
  shooterLat: number,
  shooterLng: number,
  targetLat: number,
  targetLng: number,
  walls: WallObstacle[]
): { wall: WallObstacle; hitPoint: [number, number] } | null {
  const p1: [number, number] = [shooterLat, shooterLng];
  const p2: [number, number] = [targetLat, targetLng];
  let bestDist = Infinity;
  let bestHit: { wall: WallObstacle; hitPoint: [number, number] } | null = null;

  for (const wall of walls) {
    const c = wall.corners;
    if (c.length < 3) continue;
    for (let i = 0; i < c.length; i++) {
      const e1 = c[i];
      const e2 = c[(i + 1) % c.length];
      if (segmentsIntersect(p1, p2, e1, e2)) {
        const pt = segmentIntersectionPoint(p1, p2, e1, e2) || [
          (e1[0] + e2[0]) / 2,
          (e1[1] + e2[1]) / 2,
        ];
        const d = Math.hypot(pt[0] - shooterLat, pt[1] - shooterLng);
        if (d < bestDist) {
          bestDist = d;
          bestHit = { wall, hitPoint: pt };
        }
      }
    }
  }
  return bestHit;
}
