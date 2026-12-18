import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Camera,
  LocateFixed,
  Navigation,
  SquarePlus,
  Trash2,
} from 'lucide-react';
import type {
  CombatEvent,
  LootItem,
  PlayerState,
  RoomState,
  TacticalStatus,
  WeaponId,
} from '../types/game';
import { getSpriteSrc } from '../utils/assets';
import {
  bearingDegrees,
  destinationPoint,
  distanceMeters,
  shortestAngleDiff,
} from '../utils/geometry';
import { soundEngine } from '../utils/soundEngine';
import { WEAPON_SPECS, computeAimToleranceDeg } from '../modules/weapons';
import { getLootLabel } from '../modules/loot';

interface MapArenaProps {
  room: RoomState;
  interpolatedPlayers: Record<string, PlayerState>;
  playerId: string;
  currentPlayer: PlayerState;
  headingDeg: number;
  gpsActive: boolean;
  lastCombatEvent: CombatEvent | null;
  activeWeapon: WeaponId;
  weaponMag: number;
  weaponReserve: number;
  reloading: boolean;
  onConsumeRound: () => boolean;
  onReload: () => void;
  onUpdatePosition: (lat: number, lng: number) => void;
  onPickupLoot: (item: LootItem) => void;
  onToggleCrouch: () => void;
  onAddWall: (lat: number, lng: number, angleDeg: number) => void;
  onClearWalls: () => void;
  onFireShot: (opts: {
    weapon: WeaponId;
    headingDeg: number;
  }) => void;
  onSwitchToAR: () => void;
  onStatusChange: (status: TacticalStatus) => void;
  canFire: boolean;
}

export const MapArena: React.FC<MapArenaProps> = ({
  room,
  interpolatedPlayers,
  playerId,
  currentPlayer,
  headingDeg,
  gpsActive,
  lastCombatEvent,
  activeWeapon,
  weaponMag,
  weaponReserve,
  reloading,
  onConsumeRound,
  onReload,
  onUpdatePosition,
  onPickupLoot,
  onToggleCrouch,
  onAddWall,
  onClearWalls,
  onFireShot,
  onSwitchToAR,
  onStatusChange,
  canFire,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const safeCircleRef = useRef<L.Circle | null>(null);
  const nextSafeCircleRef = useRef<L.Circle | null>(null);
  const viewConeRef = useRef<L.Polygon | null>(null);
  const playerMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const lootMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const wallLayersRef = useRef<L.Polygon[]>([]);
  const tracerLayerRef = useRef<L.LayerGroup | null>(null);

  const [placingWall, setPlacingWall] = useState(false);
  const [wallAngle, setWallAngle] = useState(0);
  const [shotFeedback, setShotFeedback] = useState<{
    text: string;
    blocked: boolean;
  } | null>(null);

  const placingWallRef = useRef(placingWall);
  const wallAngleRef = useRef(wallAngle);
  const roomRef = useRef(room);
  const currentPlayerRef = useRef(currentPlayer);
  const headingRef = useRef(headingDeg);
  const activeWeaponRef = useRef(activeWeapon);
  const canFireRef = useRef(canFire);

  placingWallRef.current = placingWall;
  wallAngleRef.current = wallAngle;
  roomRef.current = room;
  currentPlayerRef.current = currentPlayer;
  headingRef.current = headingDeg;
  activeWeaponRef.current = activeWeapon;
  canFireRef.current = canFire;

  const fireWithHeading = useCallback(
    (overrideHeading?: number) => {
      soundEngine.unlock();
      const me = currentPlayerRef.current;
      if (!canFireRef.current || !me.alive || me.knocked) return;
      if (!onConsumeRound()) return;

      const weapon = activeWeaponRef.current;
      const heading = overrideHeading ?? headingRef.current;
      soundEngine.playWeaponFire(weapon);

      // Highlight local shot direction line for 0.5s on map
      if (tracerLayerRef.current && me.lat != null && me.lng != null) {
        const rangeM = WEAPON_SPECS[weapon].rangeMeters;
        const endPt = destinationPoint(me.lat, me.lng, heading, rangeM);
        const ray = L.polyline([[me.lat, me.lng], endPt], {
          color: '#38BDF8',
          weight: 3,
          opacity: 0.9,
        }).addTo(tracerLayerRef.current);
        window.setTimeout(() => {
          if (mapRef.current) ray.remove();
        }, 500);
      }

      onFireShot({ weapon, headingDeg: heading });
    },
    [onConsumeRound, onFireShot]
  );

  // Initialize Leaflet Map cleanly (StrictMode safe)
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const initLat = currentPlayer.lat ?? room.safeZone.centerLat;
    const initLng = currentPlayer.lng ?? room.safeZone.centerLng;

    const map = L.map(el, {
      center: [initLat, initLng],
      zoom: 18,
      zoomControl: false,
      attributionControl: true,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 20,
      attribution: '© OpenStreetMap',
    }).addTo(map);

    const safeCircle = L.circle(
      [room.safeZone.centerLat, room.safeZone.centerLng],
      {
        radius: room.safeZone.radiusMeters,
        color: '#3B82F6',
        weight: 2.5,
        fillColor: '#3B82F6',
        fillOpacity: 0.08,
      }
    ).addTo(map);

    const nextSafeCircle = L.circle(
      [room.safeZone.nextCenterLat, room.safeZone.nextCenterLng],
      {
        radius: room.safeZone.nextRadiusMeters,
        color: '#F8FAFC',
        weight: 1.8,
        dashArray: '6 6',
        fillOpacity: 0,
      }
    ).addTo(map);

    const viewCone = L.polygon([], {
      color: '#22D3EE',
      weight: 1,
      fillColor: '#22D3EE',
      fillOpacity: 0.16,
    }).addTo(map);

    const tracerLayer = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (placingWallRef.current && currentPlayerRef.current.isHost) {
        onAddWall(e.latlng.lat, e.latlng.lng, wallAngleRef.current);
        soundEngine.vibrate(25);
      }
    });

    mapRef.current = map;
    safeCircleRef.current = safeCircle;
    nextSafeCircleRef.current = nextSafeCircle;
    viewConeRef.current = viewCone;
    tracerLayerRef.current = tracerLayer;

    const handleInvalidate = () => {
      try {
        map.invalidateSize({ animate: false });
      } catch {
        // Ignore if unmounted
      }
    };
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(handleInvalidate)
        : null;
    if (ro) ro.observe(el);
    window.addEventListener('orientationchange', handleInvalidate);

    return () => {
      ro?.disconnect();
      window.removeEventListener('orientationchange', handleInvalidate);
      try {
        map.stop();
        map.off();
        map.remove();
      } catch {
        // Ignore teardown errors
      }
      mapRef.current = null;
      safeCircleRef.current = null;
      nextSafeCircleRef.current = null;
      viewConeRef.current = null;
      tracerLayerRef.current = null;
      playerMarkersRef.current.clear();
      lootMarkersRef.current.clear();
      wallLayersRef.current = [];
    };
  }, []);

  // Auto pickup loot when within 10m
  useEffect(() => {
    if (
      !currentPlayer.alive ||
      currentPlayer.knocked ||
      currentPlayer.lat == null ||
      currentPlayer.lng == null
    ) {
      return;
    }
    for (const item of room.loot) {
      if (item.collected) continue;
      const d = distanceMeters(
        currentPlayer.lat,
        currentPlayer.lng,
        item.lat,
        item.lng
      );
      if (d <= 10) {
        onPickupLoot(item);
        setShotFeedback({
          text: `PICKED UP ${getLootLabel(item).toUpperCase()}`,
          blocked: false,
        });
        break;
      }
    }
  }, [
    currentPlayer.lat,
    currentPlayer.lng,
    currentPlayer.alive,
    currentPlayer.knocked,
    room.loot,
    onPickupLoot,
  ]);

  // Sync Safe Zone, Next Zone, My Heading View Cone, Walls, Loot, & Players (100m enemy visibility)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (safeCircleRef.current) {
      safeCircleRef.current.setLatLng([
        room.safeZone.centerLat,
        room.safeZone.centerLng,
      ]);
      safeCircleRef.current.setRadius(room.safeZone.radiusMeters);
    }

    if (nextSafeCircleRef.current) {
      nextSafeCircleRef.current.setLatLng([
        room.safeZone.nextCenterLat,
        room.safeZone.nextCenterLng,
      ]);
      nextSafeCircleRef.current.setRadius(room.safeZone.nextRadiusMeters);
    }

    // Update Heading View Cone on Map (60° FOV extending weapon range)
    if (viewConeRef.current && currentPlayer.lat != null && currentPlayer.lng != null) {
      const rangeM = WEAPON_SPECS[activeWeapon].rangeMeters;
      const pts: [number, number][] = [[currentPlayer.lat, currentPlayer.lng]];
      for (let a = -30; a <= 30; a += 10) {
        pts.push(
          destinationPoint(
            currentPlayer.lat,
            currentPlayer.lng,
            headingDeg + a,
            rangeM
          )
        );
      }
      viewConeRef.current.setLatLngs(pts);
    }

    for (const poly of wallLayersRef.current) {
      poly.remove();
    }
    wallLayersRef.current = room.walls.map((w) => {
      const poly = L.polygon(w.corners, {
        color: '#F59E0B',
        weight: 2,
        fillColor: '#F59E0B',
        fillOpacity: 0.35,
      }).addTo(map);
      poly.bindTooltip('COVER WALL', { direction: 'center', permanent: false });
      return poly;
    });

    // Loot markers
    const activeLootIds = new Set(
      room.loot.filter((l) => !l.collected).map((l) => l.id)
    );
    for (const [id, m] of lootMarkersRef.current.entries()) {
      if (!activeLootIds.has(id)) {
        m.remove();
        lootMarkersRef.current.delete(id);
      }
    }

    for (const item of room.loot) {
      if (item.collected || lootMarkersRef.current.has(item.id)) continue;
      const spriteName =
        item.type === 'rifle' || item.type === 'sniper' ? 'ammo_box' : item.type;
      const src = getSpriteSrc(spriteName);
      const size = item.isAirdrop ? 34 : 24;
      const icon = L.divIcon({
        className: 'lightwar-loot-marker',
        html: `
          <div style="transform: translate(-50%, -50%); display:flex; flex-direction:column; align-items:center;">
            ${
              src
                ? `<img src="${src}" style="width:${size}px;height:${size}px;object-fit:contain;filter:drop-shadow(0 0 6px ${
                    item.isAirdrop ? '#F43F5E' : '#22D3EE'
                  });" />`
                : ''
            }
            <span style="background:rgba(6,11,20,0.85);color:#E2E8F0;font-size:9px;padding:0 4px;border-radius:4px;white-space:nowrap;">
              ${getLootLabel(item)}
            </span>
          </div>
        `,
        iconSize: [0, 0],
      });
      const marker = L.marker([item.lat, item.lng], { icon }).addTo(map);
      marker.on('click', () => {
        const me = currentPlayerRef.current;
        if (me.lat == null || me.lng == null) return;
        const d = distanceMeters(me.lat, me.lng, item.lat, item.lng);
        if (d <= 15) {
          onPickupLoot(item);
          setShotFeedback({
            text: `PICKED UP ${getLootLabel(item).toUpperCase()}`,
            blocked: false,
          });
        } else {
          setShotFeedback({
            text: `MOVE CLOSER (${Math.round(d)}m) TO LOOT`,
            blocked: true,
          });
        }
      });
      lootMarkersRef.current.set(item.id, marker);
    }

    // Player markers: Own = Cyan, Team = Green, Enemy = Red (visible if <= 100m or recent shot ping)
    const now = Date.now();
    const visibleIds = new Set<string>();
    const playerSprSrc = getSpriteSrc('player_marker');
    const enemySprSrc = getSpriteSrc('enemy_marker');
    let enemyWithin50 = false;
    let lockedEnemy = false;

    for (const p of Object.values(interpolatedPlayers)) {
      if (p.lat == null || p.lng == null) continue;
      const isMe = p.id === playerId;
      const isAlly = p.team === currentPlayer.team;

      const distM =
        currentPlayer.lat != null && currentPlayer.lng != null
          ? distanceMeters(currentPlayer.lat, currentPlayer.lng, p.lat, p.lng)
          : 0;

      const revealedByShot = Boolean(p.lastShotAt && now - p.lastShotAt < 4500);
      if (!isMe && !isAlly && distM > 100 && !revealedByShot) {
        continue;
      }

      if (!isAlly && p.alive) {
        if (distM <= 50) enemyWithin50 = true;
        if (currentPlayer.lat != null && currentPlayer.lng != null && distM <= WEAPON_SPECS[activeWeapon].rangeMeters) {
          const b = bearingDegrees(currentPlayer.lat, currentPlayer.lng, p.lat, p.lng);
          const tol = computeAimToleranceDeg({
            distanceM: distM,
            targetCrouched: p.crouched,
            shooterAccuracyM: currentPlayer.accuracy ?? 8,
            targetAccuracyM: p.accuracy ?? 8,
            weapon: activeWeapon,
          });
          if (Math.abs(shortestAngleDiff(b, headingDeg)) <= tol) {
            lockedEnemy = true;
          }
        }
      }

      visibleIds.add(p.id);
      const markerSrc = isAlly ? playerSprSrc : enemySprSrc;
      const ringColor = isMe ? '#22D3EE' : isAlly ? '#22C55E' : '#F43F5E';
      const coverTag = p.knocked ? ' [KNOCK]' : p.crouched ? ' [COVER]' : '';
      const deadClass = p.alive ? '' : 'opacity-40 grayscale';

      const icon = L.divIcon({
        className: 'lightwar-map-marker',
        html: `
          <div class="flex flex-col items-center ${deadClass}" style="transform: translate(-50%, -50%);">
            <div style="
              background: rgba(6,11,20,0.9);
              border: 1px solid ${ringColor};
              color: #F8FAFC;
              font-size: 10px;
              font-family: 'JetBrains Mono', monospace;
              padding: 1px 5px;
              border-radius: 6px;
              white-space: nowrap;
              margin-bottom: 2px;
            ">${isMe ? 'YOU' : p.name} · ${p.hp}${coverTag}</div>
            ${
              markerSrc
                ? `<img src="${markerSrc}" style="width:28px;height:28px;object-fit:contain;filter:drop-shadow(0 0 8px ${ringColor});" />`
                : `<div style="width:16px;height:16px;border-radius:9999px;background:${ringColor};border:2px solid #fff;"></div>`
            }
          </div>
        `,
        iconSize: [0, 0],
      });

      const existing = playerMarkersRef.current.get(p.id);
      if (existing) {
        existing.setLatLng([p.lat, p.lng]);
        existing.setIcon(icon);
      } else {
        const marker = L.marker([p.lat, p.lng], { icon }).addTo(map);
        marker.on('click', () => {
          const me = currentPlayerRef.current;
          const target = interpolatedPlayers[p.id];
          if (
            target &&
            target.id !== playerId &&
            target.team !== me.team &&
            me.lat != null &&
            me.lng != null &&
            target.lat != null &&
            target.lng != null
          ) {
            const aimBearing = bearingDegrees(me.lat, me.lng, target.lat, target.lng);
            fireWithHeading(aimBearing);
          }
        });
        playerMarkersRef.current.set(p.id, marker);
      }
    }

    for (const [id, marker] of playerMarkersRef.current.entries()) {
      if (!visibleIds.has(id)) {
        marker.remove();
        playerMarkersRef.current.delete(id);
      }
    }

    if (!shotFeedback) {
      onStatusChange(
        lockedEnemy
          ? 'TARGET LOCKED'
          : enemyWithin50
            ? 'ENEMY SPOTTED'
            : 'SCANNING'
      );
    }
  }, [
    room,
    interpolatedPlayers,
    playerId,
    currentPlayer,
    headingDeg,
    activeWeapon,
    fireWithHeading,
    onPickupLoot,
    onStatusChange,
    shotFeedback,
  ]);

  // Highlight shot direction line for 0.5s when firing
  useEffect(() => {
    if (!lastCombatEvent || !tracerLayerRef.current) return;
    if (lastCombatEvent.shooterLat == null || lastCombatEvent.shooterLng == null) return;

    const layer = tracerLayerRef.current;
    const endPt: [number, number] =
      lastCombatEvent.impactLat != null && lastCombatEvent.impactLng != null
        ? [lastCombatEvent.impactLat, lastCombatEvent.impactLng]
        : destinationPoint(
            lastCombatEvent.shooterLat,
            lastCombatEvent.shooterLng,
            lastCombatEvent.shooterHeading ?? 0,
            WEAPON_SPECS[lastCombatEvent.weapon].rangeMeters
          );

    const color = lastCombatEvent.blocked
      ? '#F59E0B'
      : lastCombatEvent.headshot
        ? '#F43F5E'
        : '#22D3EE';

    const line = L.polyline(
      [[lastCombatEvent.shooterLat, lastCombatEvent.shooterLng], endPt],
      {
        color,
        weight: lastCombatEvent.blocked ? 3 : 4,
        dashArray: lastCombatEvent.blocked ? '6 6' : undefined,
      }
    ).addTo(layer);

    if (lastCombatEvent.shooterId === playerId) {
      setShotFeedback({
        text: lastCombatEvent.blocked
          ? lastCombatEvent.reason || 'SHOT BLOCKED BY WALL'
          : lastCombatEvent.damage > 0
            ? `${lastCombatEvent.headshot ? 'HEADSHOT' : 'HIT'} ${lastCombatEvent.targetName || ''} (-${lastCombatEvent.damage})`
            : 'MISSED',
        blocked: lastCombatEvent.blocked || lastCombatEvent.damage === 0,
      });
    }

    const t = window.setTimeout(() => {
      if (mapRef.current) line.remove();
    }, 500);
    return () => {
      window.clearTimeout(t);
      if (mapRef.current) line.remove();
    };
  }, [lastCombatEvent, playerId]);

  useEffect(() => {
    if (!shotFeedback) return;
    const t = window.setTimeout(() => setShotFeedback(null), 1500);
    return () => window.clearTimeout(t);
  }, [shotFeedback]);

  const recenterMap = () => {
    if (
      mapRef.current &&
      currentPlayer.lat != null &&
      currentPlayer.lng != null
    ) {
      mapRef.current.setView([currentPlayer.lat, currentPlayer.lng], 18, {
        animate: false,
      });
    }
  };

  const nudgeDemoPosition = (dLat: number, dLng: number) => {
    const stepFactor = currentPlayer.crouched ? 0.55 : 1.0;
    const baseLat = currentPlayer.lat ?? room.safeZone.centerLat;
    const baseLng = currentPlayer.lng ?? room.safeZone.centerLng;
    soundEngine.playStep();
    onUpdatePosition(baseLat + dLat * stepFactor, baseLng + dLng * stepFactor);
  };

  const fireIcon = getSpriteSrc('icon_fire');
  const reloadIcon = getSpriteSrc('icon_reload');
  const crouchIcon = getSpriteSrc('icon_crouch');

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#060B14]">
      <div
        ref={mapContainerRef}
        className="tactical-leaflet-map h-full w-full z-0"
      />

      {shotFeedback && (
        <div
          className={`pointer-events-none absolute top-28 left-1/2 z-30 -translate-x-1/2 rounded-xl border px-4 py-1.5 font-display text-base font-bold tracking-wider uppercase shadow-xl backdrop-blur-md landscape:top-15 ${
            shotFeedback.blocked
              ? 'border-amber-400 bg-amber-500/25 text-amber-200'
              : 'border-cyan-400 bg-cyan-500/25 text-cyan-100'
          }`}
        >
          {shotFeedback.text}
        </div>
      )}

      {/* Left Map Tools */}
      <div className="px-safe pointer-events-auto absolute top-28 left-3 z-20 flex flex-col gap-2 landscape:top-15 landscape:flex-row landscape:flex-wrap landscape:gap-1.5">
        <button
          type="button"
          onClick={onSwitchToAR}
          className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-100 backdrop-blur-md landscape:min-h-[34px] landscape:px-2 landscape:text-[10px]"
        >
          <Camera className="h-3.5 w-3.5 shrink-0" />
          <span>AR Scope</span>
        </button>

        <button
          type="button"
          onClick={recenterMap}
          className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/85 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 backdrop-blur-md landscape:min-h-[34px] landscape:px-2 landscape:text-[10px]"
        >
          <LocateFixed className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          <span>{gpsActive ? 'GPS Live' : 'Center'}</span>
        </button>

        {currentPlayer.isHost && (
          <>
            <button
              type="button"
              onClick={() => setPlacingWall((p) => !p)}
              className={`flex min-h-[40px] items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-md landscape:min-h-[34px] landscape:px-2 landscape:text-[10px] ${
                placingWall
                  ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                  : 'border-slate-700 bg-slate-900/85 text-slate-200'
              }`}
            >
              <SquarePlus className="h-3.5 w-3.5 shrink-0" />
              <span>{placingWall ? 'Tap Wall' : 'Add Wall'}</span>
            </button>

            {placingWall && (
              <button
                type="button"
                onClick={() => setWallAngle((a) => (a + 45) % 180)}
                className="flex min-h-[38px] items-center justify-center rounded-xl border border-amber-400/40 bg-slate-900/90 px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-amber-200 landscape:min-h-[34px]"
              >
                {wallAngle}°
              </button>
            )}

            {room.walls.length > 0 && (
              <button
                type="button"
                onClick={onClearWalls}
                className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-rose-500/40 bg-slate-900/85 px-2.5 py-1 text-[11px] font-semibold text-rose-200 landscape:min-h-[34px] landscape:px-2 landscape:text-[10px]"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Clear ({room.walls.length})</span>
              </button>
            )}
          </>
        )}
      </div>

      {/* Sim Move Pad when GPS inactive */}
      {!gpsActive && (
        <div className="px-safe pointer-events-auto absolute top-28 right-3 z-20 flex flex-col items-center gap-1 rounded-2xl border border-slate-700/70 bg-slate-900/85 p-2 backdrop-blur-md landscape:top-auto landscape:right-auto landscape:bottom-20 landscape:left-3 landscape:p-1.5">
          <div className="flex items-center gap-1 text-[10px] font-semibold text-slate-400">
            <Navigation className="h-3 w-3 text-cyan-400" />
            <span>{currentPlayer.crouched ? 'Creep' : 'Move'}</span>
          </div>
          <button
            type="button"
            onClick={() => nudgeDemoPosition(0.00009, 0)}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-200 active:bg-cyan-500/30 landscape:h-7 landscape:w-7"
          >
            N
          </button>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => nudgeDemoPosition(0, -0.00009)}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-200 active:bg-cyan-500/30 landscape:h-7 landscape:w-7"
            >
              W
            </button>
            <button
              type="button"
              onClick={() => nudgeDemoPosition(0, 0.00009)}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-200 active:bg-cyan-500/30 landscape:h-7 landscape:w-7"
            >
              E
            </button>
          </div>
          <button
            type="button"
            onClick={() => nudgeDemoPosition(-0.00009, 0)}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-200 active:bg-cyan-500/30 landscape:h-7 landscape:w-7"
          >
            S
          </button>
        </div>
      )}

      {/* Bottom Thumb Action Controls */}
      <div className="px-safe pointer-events-auto absolute right-3 bottom-36 left-3 z-20 flex items-end justify-between gap-2 landscape:bottom-3">
        <button
          type="button"
          onClick={onToggleCrouch}
          className={`flex h-13 w-13 items-center justify-center rounded-2xl border backdrop-blur-md transition-all active:scale-95 ${
            currentPlayer.crouched
              ? 'border-amber-400 bg-amber-500/25'
              : 'border-slate-700 bg-slate-900/85'
          }`}
          title="Crouch / Cover"
        >
          {crouchIcon && (
            <img src={crouchIcon} alt="Crouch" className="h-8 w-8 object-contain" />
          )}
        </button>

        <div className="flex items-end gap-2.5">
          <button
            type="button"
            onClick={onReload}
            disabled={reloading || weaponReserve <= 0}
            className="flex h-13 w-13 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/85 backdrop-blur-md active:scale-95 disabled:opacity-40"
            title="Reload"
          >
            {reloadIcon && (
              <img
                src={reloadIcon}
                alt="Reload"
                className={`h-7 w-7 object-contain ${reloading ? 'animate-spin' : ''}`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => fireWithHeading()}
            disabled={!canFire || reloading || weaponMag <= 0}
            className={`flex h-18 w-18 flex-col items-center justify-center rounded-full border-2 shadow-xl transition-transform active:scale-90 ${
              !canFire || reloading || weaponMag <= 0
                ? 'border-slate-700 bg-slate-800/80 opacity-50'
                : 'border-rose-300 bg-rose-500/90 shadow-rose-500/35'
            }`}
            title={`Fire Along Heading (${WEAPON_SPECS[activeWeapon].shortName})`}
          >
            {fireIcon && (
              <img src={fireIcon} alt="Fire" className="h-11 w-11 object-contain" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
