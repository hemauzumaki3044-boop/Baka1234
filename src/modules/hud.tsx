import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Copy,
  HeartPulse,
  LogOut,
  MapPin,
  Maximize2,
  Minimize2,
  Radio,
  Satellite,
  Settings,
  Skull,
  Users,
} from 'lucide-react';
import type {
  CombatEvent,
  GameMode,
  GpsQuality,
  PlayerState,
  RoomState,
  TacticalStatus,
  UserSettings,
  WeaponId,
} from '../types/game';
import { getSpriteSrc } from '../utils/assets';
import {
  bearingDegrees,
  distanceMeters,
  shortestAngleDiff,
} from '../utils/geometry';
import { soundEngine } from '../utils/soundEngine';
import { WeaponInventory, WEAPON_SPECS } from './weapons';
import { formatKillFeedLine } from './match';

interface PubgHudProps {
  room: RoomState;
  interpolatedPlayers: Record<string, PlayerState>;
  playerId: string;
  currentPlayer: PlayerState;
  isDemoMode: boolean;
  mode: GameMode;
  onModeChange: (mode: GameMode) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  headingDeg: number;
  needsCalibration: boolean;
  gpsAccuracy: number | null;
  gpsQuality: GpsQuality;
  rejectedJumps: number;
  tacticalStatus: TacticalStatus;
  activeWeapon: WeaponId;
  inventory: WeaponInventory;
  onSwitchWeapon: (weapon: WeaponId) => void;
  healingProgress: number | null;
  onStartHeal: () => void;
  onReviveTeammate: (allyId: string) => void;
  lastCombatEvent: CombatEvent | null;
  settings: UserSettings;
  onOpenSettings: () => void;
  onLeaveMatch: () => void;
}

const COMPASS_POINTS = [
  { deg: 0, label: 'N' },
  { deg: 45, label: 'NE' },
  { deg: 90, label: 'E' },
  { deg: 135, label: 'SE' },
  { deg: 180, label: 'S' },
  { deg: 225, label: 'SW' },
  { deg: 270, label: 'W' },
  { deg: 315, label: 'NW' },
];

export const PubgHud: React.FC<PubgHudProps> = ({
  room,
  interpolatedPlayers,
  playerId,
  currentPlayer,
  isDemoMode,
  mode,
  onModeChange,
  isFullscreen,
  onToggleFullscreen,
  headingDeg,
  needsCalibration,
  gpsAccuracy,
  gpsQuality,
  rejectedJumps,
  tacticalStatus,
  activeWeapon,
  inventory,
  onSwitchWeapon,
  healingProgress,
  onStartHeal,
  onReviveTeammate,
  lastCombatEvent,
  settings,
  onOpenSettings,
  onLeaveMatch,
}) => {
  const radarCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [damageFlashAngle, setDamageFlashAngle] = useState<number | null>(null);
  const [reviveProgress, setReviveProgress] = useState<number | null>(null);
  const reviveTimerRef = useRef<number | null>(null);
  const lastRadarPingRef = useRef(0);

  const playersList = useMemo(
    () => Object.values(interpolatedPlayers),
    [interpolatedPlayers]
  );
  const playersAlive = useMemo(
    () => playersList.filter((p) => p.alive).length,
    [playersList]
  );

  const knockedAlly = useMemo(
    () =>
      playersList.find(
        (p) =>
          p.id !== playerId &&
          p.team === currentPlayer.team &&
          p.alive &&
          p.knocked
      ) ?? null,
    [playersList, playerId, currentPlayer.team]
  );

  const outsideZone = useMemo(() => {
    if (currentPlayer.lat == null || currentPlayer.lng == null) return false;
    return (
      distanceMeters(
        currentPlayer.lat,
        currentPlayer.lng,
        room.safeZone.centerLat,
        room.safeZone.centerLng
      ) > room.safeZone.radiusMeters
    );
  }, [
    currentPlayer.lat,
    currentPlayer.lng,
    room.safeZone.centerLat,
    room.safeZone.centerLng,
    room.safeZone.radiusMeters,
  ]);

  const zoneWarning30s =
    room.matchPhase === 'playing' &&
    room.safeZone.shrinkTimer <= 30 &&
    room.safeZone.shrinkTimer > 23;

  // Player distance/bearing table (used by Radar + Debug overlay + Compass)
  const trackedPlayers = useMemo(() => {
    if (currentPlayer.lat == null || currentPlayer.lng == null) return [];
    return playersList
      .filter((p) => p.id !== playerId && p.alive && p.lat != null && p.lng != null)
      .map((p) => {
        const distM = distanceMeters(
          currentPlayer.lat!,
          currentPlayer.lng!,
          p.lat!,
          p.lng!
        );
        const bearing = bearingDegrees(
          currentPlayer.lat!,
          currentPlayer.lng!,
          p.lat!,
          p.lng!
        );
        const relDeg = shortestAngleDiff(bearing, headingDeg);
        return {
          id: p.id,
          name: p.name,
          isAlly: p.team === currentPlayer.team,
          distM,
          bearing,
          relDeg,
          accuracy: p.accuracy,
        };
      })
      .sort((a, b) => a.distM - b.distM);
  }, [playersList, playerId, currentPlayer.lat, currentPlayer.lng, currentPlayer.team, headingDeg]);

  const nearestEnemy = useMemo(
    () => trackedPlayers.find((t) => !t.isAlly) ?? null,
    [trackedPlayers]
  );

  // Trigger radar ping sound when any enemy enters within 20m (4s cooldown)
  useEffect(() => {
    if (!nearestEnemy || nearestEnemy.distM > 20 || room.matchPhase !== 'playing') {
      return;
    }
    const now = Date.now();
    if (now - lastRadarPingRef.current >= 4000) {
      lastRadarPingRef.current = now;
      soundEngine.playPing();
    }
  }, [nearestEnemy, room.matchPhase]);

  // Trigger red directional damage flash when local player takes damage
  useEffect(() => {
    if (
      !lastCombatEvent ||
      lastCombatEvent.targetId !== playerId ||
      lastCombatEvent.blocked ||
      lastCombatEvent.damage <= 0
    ) {
      return;
    }
    let angle = 180;
    if (
      lastCombatEvent.shooterLat != null &&
      lastCombatEvent.shooterLng != null &&
      currentPlayer.lat != null &&
      currentPlayer.lng != null
    ) {
      const bearing = bearingDegrees(
        currentPlayer.lat,
        currentPlayer.lng,
        lastCombatEvent.shooterLat,
        lastCombatEvent.shooterLng
      );
      angle = (bearing - headingDeg + 360) % 360;
    }
    setDamageFlashAngle(angle);
    const t = window.setTimeout(() => setDamageFlashAngle(null), 650);
    return () => window.clearTimeout(t);
  }, [
    lastCombatEvent,
    playerId,
    currentPlayer.lat,
    currentPlayer.lng,
    headingDeg,
  ]);

  // Draw Nearby Circular Radar (100m radius, heading-up relative to phone orientation)
  useEffect(() => {
    const canvas = radarCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const S = canvas.width;
    const cx = S / 2;
    const cy = S / 2;
    const R = S * 0.46;

    ctx.clearRect(0, 0, S, S);

    // Circular radar mask
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 11, 20, 0.9)';
    ctx.fill();
    ctx.clip();

    // Concentric range rings (20m ping ring, 50m, 100m)
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.2)';
    ctx.lineWidth = 1;
    [0.2, 0.5, 1.0].forEach((f, idx) => {
      ctx.beginPath();
      ctx.strokeStyle =
        idx === 0 ? 'rgba(244, 63, 94, 0.35)' : 'rgba(51, 65, 85, 0.55)';
      ctx.arc(cx, cy, R * f, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Forward 60° FOV wedge (pointing UP = phone heading)
    ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R, -Math.PI / 2 - Math.PI / 6, -Math.PI / 2 + Math.PI / 6);
    ctx.closePath();
    ctx.fill();

    // Safe zone dot/circle projected relative to heading
    if (currentPlayer.lat != null && currentPlayer.lng != null) {
      const zoneDist = distanceMeters(
        currentPlayer.lat,
        currentPlayer.lng,
        room.safeZone.centerLat,
        room.safeZone.centerLng
      );
      const zoneBearing = bearingDegrees(
        currentPlayer.lat,
        currentPlayer.lng,
        room.safeZone.centerLat,
        room.safeZone.centerLng
      );
      const zoneRel = (shortestAngleDiff(zoneBearing, headingDeg) * Math.PI) / 180;
      const zx = cx + Math.sin(zoneRel) * (zoneDist / 100) * R;
      const zy = cy - Math.cos(zoneRel) * (zoneDist / 100) * R;
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.65)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(zx, zy, (room.safeZone.radiusMeters / 100) * R, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Tracked players within 100m relative to my heading
    for (const tp of trackedPlayers) {
      const clampedDist = Math.min(100, tp.distM);
      const rad = (tp.relDeg * Math.PI) / 180;
      const px = cx + Math.sin(rad) * (clampedDist / 100) * R;
      const py = cy - Math.cos(rad) * (clampedDist / 100) * R;

      ctx.fillStyle = tp.isAlly ? '#22C55E' : '#F43F5E';
      ctx.beginPath();
      ctx.arc(px, py, tp.distM <= 20 && !tp.isAlly ? 3.5 : 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center self cyan dot
    ctx.fillStyle = '#22D3EE';
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // Outer circular ring border
    ctx.strokeStyle = nearestEnemy && nearestEnemy.distM <= 20 ? '#F43F5E' : 'rgba(51, 65, 85, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();
  }, [room.safeZone, currentPlayer.lat, currentPlayer.lng, headingDeg, trackedPlayers, nearestEnemy]);

  const stopReviveChannel = () => {
    if (reviveTimerRef.current !== null) {
      window.clearInterval(reviveTimerRef.current);
      reviveTimerRef.current = null;
    }
    setReviveProgress(null);
  };

  const startReviveChannel = (allyId: string) => {
    if (currentPlayer.knocked || !currentPlayer.alive) return;
    stopReviveChannel();
    const start = Date.now();
    const duration = 5000;
    setReviveProgress(0);
    reviveTimerRef.current = window.setInterval(() => {
      const elapsed = Date.now() - start;
      const p = Math.min(1, elapsed / duration);
      setReviveProgress(p);
      if (p >= 1) {
        stopReviveChannel();
        onReviveTeammate(allyId);
      }
    }, 60);
  };

  useEffect(() => {
    return () => stopReviveChannel();
  }, []);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore
    }
  };

  const medkitSrc = getSpriteSrc('medkit');
  const armorSrc = getSpriteSrc('armor');
  const helmetSrc = getSpriteSrc('helmet');

  const hpBarColor =
    currentPlayer.hp > 60
      ? 'bg-emerald-400'
      : currentPlayer.hp > 30
        ? 'bg-amber-400'
        : 'bg-rose-500';

  const gpsBadgeStyle =
    gpsQuality === 'Good'
      ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15'
      : gpsQuality === 'Medium'
        ? 'text-amber-300 border-amber-500/40 bg-amber-500/15'
        : 'text-rose-300 border-rose-500/40 bg-rose-500/15';

  return (
    <>
      {outsideZone && (
        <div
          className="pointer-events-none fixed inset-0 z-20 transition-opacity duration-300"
          style={{
            boxShadow: 'inset 0 0 85px 28px rgba(59, 130, 246, 0.6)',
          }}
        />
      )}

      {damageFlashAngle !== null && (
        <div
          className="pointer-events-none fixed inset-0 z-30"
          style={{
            boxShadow: 'inset 0 0 90px 30px rgba(244, 63, 94, 0.65)',
          }}
        >
          <div
            className="absolute top-1/2 left-1/2 h-44 w-44 -translate-x-1/2 -translate-y-1/2"
            style={{ transform: `rotate(${damageFlashAngle}deg)` }}
          >
            <div className="mx-auto h-4 w-16 rounded-full bg-rose-500/90 blur-[2px]" />
          </div>
        </div>
      )}

      {/* Top PUBG HUD Header */}
      <header className="px-safe pointer-events-auto fixed top-0 right-0 left-0 z-30 border-b border-slate-800/80 bg-[#060B14]/88 px-2.5 pt-1.5 pb-1.5 backdrop-blur-md landscape:py-1">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2">
          {/* Top-Left Circular Nearby Radar + Room & GPS Quality */}
          <div className="flex items-center gap-2">
            <canvas
              ref={radarCanvasRef}
              width={64}
              height={64}
              className="h-14 w-14 shrink-0 rounded-full landscape:h-11 landscape:w-11"
            />
            <div className="flex flex-col gap-0.5 text-[11px]">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={copyCode}
                  className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-200"
                >
                  <span>{isDemoMode ? 'SOLO' : `#${room.code}`}</span>
                  {copied ? (
                    <Check className="h-3 w-3 text-cyan-400" />
                  ) : (
                    <Copy className="h-3 w-3 text-slate-400" />
                  )}
                </button>
                <span
                  className={`flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold ${gpsBadgeStyle}`}
                  title="GPS Signal Quality"
                >
                  <Satellite className="h-2.5 w-2.5" />
                  <span>{gpsQuality}</span>
                </span>
              </div>
              <div className="font-mono-tabular text-[10px] text-cyan-300">
                Zone P{room.safeZone.phase} · {room.safeZone.shrinkTimer}s
              </div>
              <div className="text-[10px] font-semibold text-slate-400 landscape:hidden sm:landscape:block">
                {tacticalStatus}
              </div>
            </div>
          </div>

          {/* Center Compass + Alive / Kills + Nearest Enemy GPS */}
          <div className="flex flex-1 flex-col items-center">
            <div className="flex items-center gap-2 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-0.5 font-mono-tabular text-[10px]">
              {COMPASS_POINTS.map((pt) => {
                const diff = Math.abs(
                  ((pt.deg - headingDeg + 540) % 360) - 180
                );
                if (diff > 75) return null;
                const active = diff < 23;
                return (
                  <span
                    key={pt.label}
                    className={active ? 'font-bold text-amber-300' : 'text-slate-500'}
                  >
                    {pt.label}
                  </span>
                );
              })}
              <span className="border-l border-slate-800 pl-1.5 font-bold text-white">
                {headingDeg}°
              </span>
            </div>

            <div className="mt-1 flex items-center gap-3 font-mono-tabular text-xs font-bold landscape:mt-0.5 landscape:text-[11px]">
              <span className="flex items-center gap-1 text-white">
                <Users className="h-3.5 w-3.5 text-cyan-400" />
                {playersAlive} Alive
              </span>
              <span className="flex items-center gap-1 text-rose-300">
                <Skull className="h-3.5 w-3.5" />
                {currentPlayer.kills} Kills
              </span>
              {nearestEnemy && (
                <span className="hidden items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.2 text-[10px] text-rose-200 sm:flex">
                  <span>
                    {Math.abs(nearestEnemy.relDeg) < 18
                      ? '↑'
                      : nearestEnemy.relDeg > 0
                        ? '↗'
                        : '↖'}
                  </span>
                  <span>
                    {nearestEnemy.name} {Math.round(nearestEnemy.distM)}m
                  </span>
                </span>
              )}
            </div>
          </div>

          {/* Right: Landscape Mode Tabs + Fullscreen + Settings + Leave */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="hidden items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/90 p-0.5 landscape:flex">
              {(
                [
                  { id: 'ar', label: 'AR', Icon: Camera },
                  { id: 'map', label: 'Map', Icon: MapPin },
                  { id: 'round', label: 'Ring', Icon: Radio },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onModeChange(id)}
                  className={`flex h-8 items-center gap-1 rounded-lg px-2 text-[10px] font-bold transition-colors ${
                    mode === id
                      ? 'bg-cyan-500/25 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label="Toggle Fullscreen Landscape"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-cyan-300 landscape:h-9 landscape:w-9"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Settings"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-white landscape:h-9 landscape:w-9"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onLeaveMatch}
              aria-label="Leave Match"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-rose-300 landscape:h-9 landscape:w-9"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Compass Calibration Hint */}
      {needsCalibration && (
        <div className="pointer-events-none fixed top-20 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-amber-400/60 bg-amber-950/90 px-3 py-1 text-[11px] font-semibold text-amber-200 shadow-lg landscape:top-15">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>Calibrate compass (move phone in figure-8)</span>
        </div>
      )}

      {/* GPS Debug Telemetry View (when enabled in Settings) */}
      {settings.gpsDebug && (
        <div className="pointer-events-none fixed top-36 right-3 z-20 w-52 rounded-xl border border-cyan-500/40 bg-slate-950/90 p-2.5 font-mono-tabular text-[10px] text-slate-200 shadow-xl backdrop-blur-md landscape:top-24">
          <div className="font-bold text-cyan-300">GPS DEBUG TELEMETRY</div>
          <div className="mt-1">
            Fix: {gpsQuality} (±{gpsAccuracy != null ? Math.round(gpsAccuracy) : '?'}m)
          </div>
          <div>
            Pos: {currentPlayer.lat?.toFixed(5) ?? '-'},{' '}
            {currentPlayer.lng?.toFixed(5) ?? '-'}
          </div>
          <div>
            Heading: {headingDeg}° · Jumps Ignored: {rejectedJumps}
          </div>
          <div className="mt-1 border-t border-slate-800 pt-1 text-[9px] text-slate-400">
            {trackedPlayers.slice(0, 4).map((tp) => (
              <div key={tp.id} className="flex justify-between">
                <span className={tp.isAlly ? 'text-emerald-300' : 'text-rose-300'}>
                  {tp.name}
                </span>
                <span>
                  {Math.round(tp.distM)}m @ {Math.round(tp.bearing)}°
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Kill Feed */}
      {room.killFeed.length > 0 && (
        <div className="pointer-events-none fixed top-20 right-3 z-20 flex max-w-[210px] flex-col items-end gap-1 landscape:top-15">
          {room.killFeed.slice(0, 3).map((kf) => (
            <div
              key={kf.id}
              className="rounded-md border border-slate-700/60 bg-slate-950/80 px-2 py-0.5 text-[10px] font-medium text-slate-200 backdrop-blur-sm"
            >
              {formatKillFeedLine(kf)}
            </div>
          ))}
        </div>
      )}

      {/* Zone Warning / Outside Zone Alert */}
      {(zoneWarning30s || outsideZone) && !needsCalibration && (
        <div className="pointer-events-none fixed top-20 left-1/2 z-30 -translate-x-1/2 rounded-xl border border-blue-400/60 bg-blue-950/85 px-3 py-1 font-display text-sm font-bold tracking-wider text-blue-100 uppercase shadow-lg backdrop-blur-md landscape:top-15">
          {outsideZone
            ? 'OUTSIDE SAFE ZONE · MOVE IN!'
            : 'Zone closing in 30s!'}
        </div>
      )}

      {/* Knocked Bleed-Out Banner OR Teammate Revive Hold Button */}
      {currentPlayer.knocked && currentPlayer.alive && (
        <div className="pointer-events-none fixed top-32 left-1/2 z-30 -translate-x-1/2 rounded-xl border border-rose-400 bg-rose-950/90 px-4 py-2 text-center shadow-xl landscape:top-16">
          <div className="font-display text-lg font-bold tracking-wider text-rose-100">
            KNOCKED DOWN · {currentPlayer.bleedOutTimer}s
          </div>
          <div className="text-[11px] text-rose-200">
            Crawl to cover — waiting for squad revive
          </div>
        </div>
      )}

      {knockedAlly && !currentPlayer.knocked && currentPlayer.alive && (
        <div className="pointer-events-auto fixed bottom-56 left-1/2 z-30 -translate-x-1/2 landscape:bottom-24">
          <button
            type="button"
            onPointerDown={() => startReviveChannel(knockedAlly.id)}
            onPointerUp={stopReviveChannel}
            onPointerCancel={stopReviveChannel}
            onPointerLeave={stopReviveChannel}
            className="flex min-h-[48px] items-center gap-2 rounded-2xl border border-emerald-400 bg-emerald-500/90 px-5 py-2.5 text-xs font-bold tracking-wider text-slate-950 uppercase shadow-xl active:scale-95"
          >
            <HeartPulse className="h-4 w-4" />
            <span>
              {reviveProgress !== null
                ? `Reviving ${knockedAlly.name}... ${Math.round(reviveProgress * 100)}%`
                : `Hold 5s to Revive ${knockedAlly.name}`}
            </span>
          </button>
        </div>
      )}

      {/* Bottom PUBG Loadout Strip */}
      <div className="pointer-events-auto fixed right-2 bottom-17 left-2 z-20 mx-auto flex max-w-xl flex-col gap-1.5 rounded-2xl border border-slate-800/90 bg-[#060B14]/88 px-2.5 py-2 backdrop-blur-md landscape:right-auto landscape:bottom-2 landscape:left-1/2 landscape:w-[min(400px,calc(100vw-290px))] landscape:-translate-x-1/2 landscape:gap-1 landscape:px-2 landscape:py-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-1 items-center gap-2">
            <span className="font-mono-tabular text-[11px] font-bold text-white">
              HP {currentPlayer.hp}
            </span>
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-all duration-150 ${hpBarColor}`}
                style={{ width: `${currentPlayer.hp}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 font-mono-tabular text-[10px] font-bold text-slate-200">
            <span className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-1.5 py-0.5">
              {armorSrc && <img src={armorSrc} alt="Armor" className="h-3.5 w-3.5" />}
              <span>Lv{currentPlayer.armorLevel}</span>
            </span>
            <span className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-1.5 py-0.5">
              {helmetSrc && <img src={helmetSrc} alt="Helmet" className="h-3.5 w-3.5" />}
              <span>Lv{currentPlayer.helmetLevel}</span>
            </span>
          </div>

          <button
            type="button"
            onClick={onStartHeal}
            disabled={
              currentPlayer.medkits <= 0 ||
              currentPlayer.hp >= 100 ||
              healingProgress !== null ||
              currentPlayer.knocked ||
              !currentPlayer.alive
            }
            className="flex min-h-[32px] items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 font-mono-tabular text-[10px] font-bold text-emerald-200 disabled:opacity-40 landscape:min-h-[28px]"
          >
            {medkitSrc && <img src={medkitSrc} alt="Medkit" className="h-4 w-4" />}
            <span>
              {healingProgress !== null
                ? `${Math.round(healingProgress * 100)}%`
                : `x${currentPlayer.medkits}`}
            </span>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(['pistol', 'rifle', 'sniper'] as WeaponId[]).map((wId) => {
            const slot = inventory[wId];
            const active = activeWeapon === wId;
            return (
              <button
                key={wId}
                type="button"
                onClick={() => onSwitchWeapon(wId)}
                className={`flex min-h-[34px] items-center justify-between rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors landscape:min-h-[30px] landscape:px-1.5 ${
                  active
                    ? 'border-cyan-400 bg-cyan-500/20 text-white'
                    : 'border-slate-800 bg-slate-950/90 text-slate-400'
                }`}
              >
                <span className="truncate">{WEAPON_SPECS[wId].shortName}</span>
                <span className="font-mono-tabular text-[10px] text-cyan-300">
                  {slot.mag}/{slot.reserve}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
};
