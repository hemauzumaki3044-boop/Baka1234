import { useEffect, useRef, useState } from 'react';
import type { PlayerState } from '../types/game';

interface InterpTarget {
  prevLat: number;
  prevLng: number;
  targetLat: number;
  targetLng: number;
  updatedAt: number;
}

export function useInterpolatedPlayers(
  players: Record<string, PlayerState>,
  localPlayerId: string | null
): Record<string, PlayerState> {
  const [rendered, setRendered] = useState<Record<string, PlayerState>>(players);
  const targetsRef = useRef<Map<string, InterpTarget>>(new Map());
  const latestPlayersRef = useRef(players);
  latestPlayersRef.current = players;

  useEffect(() => {
    const now = performance.now();
    const map = targetsRef.current;

    for (const [id, p] of Object.entries(players)) {
      if (id === localPlayerId || p.lat == null || p.lng == null) continue;
      const existing = map.get(id);
      if (!existing) {
        map.set(id, {
          prevLat: p.lat,
          prevLng: p.lng,
          targetLat: p.lat,
          targetLng: p.lng,
          updatedAt: now,
        });
      } else if (existing.targetLat !== p.lat || existing.targetLng !== p.lng) {
        const elapsed = Math.min(1, (now - existing.updatedAt) / 480);
        const curLat = existing.prevLat + (existing.targetLat - existing.prevLat) * elapsed;
        const curLng = existing.prevLng + (existing.targetLng - existing.prevLng) * elapsed;
        map.set(id, {
          prevLat: curLat,
          prevLng: curLng,
          targetLat: p.lat,
          targetLng: p.lng,
          updatedAt: now,
        });
      }
    }

    for (const id of map.keys()) {
      if (!players[id]) map.delete(id);
    }
  }, [players, localPlayerId]);

  useEffect(() => {
    let rafId = 0;
    let active = true;

    const step = () => {
      if (!active) return;
      const now = performance.now();
      const base = latestPlayersRef.current;
      const next: Record<string, PlayerState> = {};
      let animating = false;

      for (const [id, p] of Object.entries(base)) {
        const t = targetsRef.current.get(id);
        if (!t || id === localPlayerId || p.lat == null || p.lng == null) {
          next[id] = p;
          continue;
        }
        const alpha = Math.min(1, (now - t.updatedAt) / 480);
        const lat = t.prevLat + (t.targetLat - t.prevLat) * alpha;
        const lng = t.prevLng + (t.targetLng - t.prevLng) * alpha;
        if (alpha < 1) animating = true;
        next[id] = { ...p, lat, lng };
      }

      setRendered(next);
      if (animating) {
        rafId = requestAnimationFrame(step);
      } else {
        rafId = 0;
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [players, localPlayerId]);

  return rendered;
}
