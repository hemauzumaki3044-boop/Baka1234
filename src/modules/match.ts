import type { KillFeedEntry, PlayerState, RoomState } from '../types/game.ts';

export function formatKillFeedLine(entry: KillFeedEntry): string {
  return `${entry.killerName} killed ${entry.victimName} with ${entry.weaponName}${
    entry.headshot ? ' (Headshot)' : ''
  }`;
}

export function computeSurvivalTimeSec(room: RoomState): number {
  if (!room.matchStartTime) return 0;
  return Math.max(0, Math.floor((Date.now() - room.matchStartTime) / 1000));
}

export function formatDurationClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function computePlayerRank(
  players: PlayerState[],
  currentPlayerId: string
): { rank: number; total: number } {
  const sorted = [...players].sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.knocked !== b.knocked) return a.knocked ? 1 : -1;
    if (b.kills !== a.kills) return b.kills - a.kills;
    return b.damageDealt - a.damageDealt;
  });
  const idx = sorted.findIndex((p) => p.id === currentPlayerId);
  return {
    rank: idx >= 0 ? idx + 1 : sorted.length,
    total: sorted.length,
  };
}
