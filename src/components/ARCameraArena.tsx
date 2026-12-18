import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, RotateCw, Video, VideoOff, ZoomIn } from 'lucide-react';
import type {
  CombatEvent,
  PlayerState,
  TacticalStatus,
  UserSettings,
  WallObstacle,
  WeaponId,
} from '../types/game';
import { getSprite, getSpriteSrc } from '../utils/assets';
import {
  bearingDegrees,
  distanceMeters,
  findWallHitBetween,
  shortestAngleDiff,
} from '../utils/geometry';
import { soundEngine } from '../utils/soundEngine';
import { WEAPON_SPECS, computeAimToleranceDeg } from '../modules/weapons';

interface TracerFx {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  blocked: boolean;
  life: number;
}

interface SparkFx {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
}

interface MarkerFx {
  x: number;
  y: number;
  headshot: boolean;
  blocked: boolean;
  life: number;
}

interface FloatingBanner {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}

interface ARCameraArenaProps {
  players: Record<string, PlayerState>;
  playerId: string;
  currentPlayer: PlayerState;
  walls: WallObstacle[];
  headingDeg: number;
  compassPermissionNeeded: boolean;
  onRequestCompassPermission: () => void;
  onNudgeHeading: (deltaDeg: number) => void;
  crouched: boolean;
  onToggleCrouch: () => void;
  activeWeapon: WeaponId;
  weaponMag: number;
  weaponReserve: number;
  reloading: boolean;
  reloadProgress: number;
  onConsumeRound: () => boolean;
  onReload: () => void;
  settings: UserSettings;
  lastCombatEvent: CombatEvent | null;
  onFireShot: (opts: {
    weapon: WeaponId;
    headingDeg: number;
    scoped: boolean;
  }) => void;
  onStatusChange: (status: TacticalStatus) => void;
  canFire: boolean;
}

export const ARCameraArena: React.FC<ARCameraArenaProps> = ({
  players,
  playerId,
  currentPlayer,
  walls,
  headingDeg,
  compassPermissionNeeded,
  onRequestCompassPermission,
  onNudgeHeading,
  crouched,
  onToggleCrouch,
  activeWeapon,
  weaponMag,
  weaponReserve,
  reloading,
  reloadProgress,
  onConsumeRound,
  onReload,
  settings,
  lastCombatEvent,
  onFireShot,
  onStatusChange,
  canFire,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [cameraState, setCameraState] = useState<'pending' | 'live' | 'fallback'>('pending');
  const [scoped, setScoped] = useState(false);
  const [shakePx, setShakePx] = useState({ x: 0, y: 0 });

  const spreadRef = useRef(8);
  const gunKickRef = useRef(0);
  const muzzleFlashLifeRef = useRef(0);
  const lastShotAtRef = useRef(0);
  const autoFireTimerRef = useRef<number | null>(null);
  const dragStartXRef = useRef<number | null>(null);

  const tracersRef = useRef<TracerFx[]>([]);
  const sparksRef = useRef<SparkFx[]>([]);
  const markersRef = useRef<MarkerFx[]>([]);
  const bannersRef = useRef<FloatingBanner[]>([]);
  const statusRef = useRef<TacticalStatus>('SCANNING');

  const playersRef = useRef(players);
  const currentPlayerRef = useRef(currentPlayer);
  const wallsRef = useRef(walls);
  const headingRef = useRef(headingDeg);
  const canFireRef = useRef(canFire);
  const activeWeaponRef = useRef(activeWeapon);
  const crouchedRef = useRef(crouched);
  const scopedRef = useRef(scoped);
  const settingsRef = useRef(settings);

  playersRef.current = players;
  currentPlayerRef.current = currentPlayer;
  wallsRef.current = walls;
  headingRef.current = headingDeg;
  canFireRef.current = canFire;
  activeWeaponRef.current = activeWeapon;
  crouchedRef.current = crouched;
  scopedRef.current = scoped;
  settingsRef.current = settings;

  useEffect(() => {
    if (activeWeapon !== 'sniper' && scoped) {
      setScoped(false);
    }
  }, [activeWeapon, scoped]);

  // Rear Camera ONLY as AR background with strict unmount cleanup
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    async function initCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (!cancelled) setCameraState('fallback');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraState('live');
      } catch {
        if (!cancelled) setCameraState('fallback');
      }
    }

    initCamera();
    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Show hit / headshot / wall-block markers & banners when combat events arrive for our shots
  useEffect(() => {
    if (!lastCombatEvent || lastCombatEvent.shooterId !== playerId || lastCombatEvent.mode !== 'ar') {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cx = canvas.width * 0.5;
    const cy = canvas.height * 0.46;

    if (lastCombatEvent.blocked) {
      markersRef.current.push({ x: cx, y: cy, headshot: false, blocked: true, life: 1 });
      bannersRef.current.push({
        x: cx,
        y: Math.max(80, cy - 34),
        text: lastCombatEvent.reason || 'SHOT BLOCKED BY WALL',
        color: '#F59E0B',
        life: 1.35,
      });
    } else if (lastCombatEvent.damage > 0 && lastCombatEvent.targetId) {
      const isHead = Boolean(lastCombatEvent.headshot);
      markersRef.current.push({ x: cx, y: cy, headshot: isHead, blocked: false, life: 1 });
      const sparkCount = settingsRef.current.graphicsQuality === 'low' ? 6 : 14;
      for (let i = 0; i < sparkCount; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 2 + Math.random() * 5;
        sparksRef.current.push({
          x: cx,
          y: cy,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 1,
          size: isHead ? 15 : 11,
        });
      }
      bannersRef.current.push({
        x: cx,
        y: Math.max(80, cy - 34),
        text: lastCombatEvent.killed
          ? `ELIMINATED +100`
          : lastCombatEvent.knocked
            ? `KNOCKED -${lastCombatEvent.damage}`
            : isHead
              ? `HEADSHOT -${lastCombatEvent.damage}`
              : `HIT -${lastCombatEvent.damage}`,
        color: isHead ? '#F43F5E' : '#22D3EE',
        life: 1.3,
      });
    }
  }, [lastCombatEvent, playerId]);

  const triggerFire = useCallback(() => {
    soundEngine.unlock();
    if (!canFireRef.current) return;

    const weapon = activeWeaponRef.current;
    const spec = WEAPON_SPECS[weapon];
    const now = Date.now();
    if (now - lastShotAtRef.current < spec.fireRateMs) return;
    if (!onConsumeRound()) return;
    lastShotAtRef.current = now;

    const canvas = canvasRef.current;
    if (canvas) {
      const W = canvas.width;
      const H = canvas.height;
      tracersRef.current.push({
        startX: W > H ? W * 0.68 : W * 0.62,
        startY: H * 0.88,
        endX: W * 0.5,
        endY: H * 0.46,
        blocked: false,
        life: 1,
      });
    }

    gunKickRef.current = 1;
    muzzleFlashLifeRef.current = 1;
    spreadRef.current = Math.min(34, spreadRef.current + spec.spreadPerShot);

    const shakeAmt = weapon === 'sniper' ? 7 : weapon === 'rifle' ? 3.5 : 2;
    setShakePx({
      x: (Math.random() - 0.5) * shakeAmt * 2,
      y: (Math.random() - 0.5) * shakeAmt * 2,
    });
    window.setTimeout(() => setShakePx({ x: 0, y: 0 }), 75);

    soundEngine.playWeaponFire(weapon);

    onFireShot({
      weapon,
      headingDeg: headingRef.current,
      scoped: scopedRef.current,
    });
  }, [onConsumeRound, onFireShot]);

  const stopAutoFire = useCallback(() => {
    if (autoFireTimerRef.current !== null) {
      window.clearInterval(autoFireTimerRef.current);
      autoFireTimerRef.current = null;
    }
  }, []);

  const startFireHold = useCallback(() => {
    triggerFire();
    const spec = WEAPON_SPECS[activeWeaponRef.current];
    if (spec.auto) {
      stopAutoFire();
      autoFireTimerRef.current = window.setInterval(() => {
        triggerFire();
      }, spec.fireRateMs);
    }
  }, [stopAutoFire, triggerFire]);

  useEffect(() => {
    return () => stopAutoFire();
  }, [stopAutoFire]);

  // 60fps Canvas 2D GPS-based AR Overlay & Gun Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let tick = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      canvas.width = parent.clientWidth;
      canvas.height = parent.clientHeight;
    };
    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);

    const frame = () => {
      tick++;
      const W = canvas.width;
      const H = canvas.height;
      const isLandscape = W > H;
      ctx.clearRect(0, 0, W, H);

      const weapon = activeWeaponRef.current;
      const spec = WEAPON_SPECS[weapon];
      const targetBaseSpread = crouchedRef.current
        ? spec.baseSpread * 0.65
        : spec.baseSpread;
      spreadRef.current += (targetBaseSpread - spreadRef.current) * 0.12;
      gunKickRef.current = Math.max(0, gunKickRef.current - 0.12);
      muzzleFlashLifeRef.current = Math.max(0, muzzleFlashLifeRef.current - 0.25);

      // Dark tactical fallback grid if camera permission denied / unavailable
      if (cameraState !== 'live') {
        const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
        bgGrad.addColorStop(0, '#040811');
        bgGrad.addColorStop(0.55, '#091528');
        bgGrad.addColorStop(1, '#040914');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        ctx.strokeStyle = 'rgba(34, 211, 238, 0.12)';
        ctx.lineWidth = 1;
        const horizon = H * 0.42;
        for (let i = -8; i <= 8; i++) {
          ctx.beginPath();
          ctx.moveTo(W * 0.5 + i * 24, horizon);
          ctx.lineTo(W * 0.5 + i * 165, H);
          ctx.stroke();
        }
        for (let r = 0; r < 9; r++) {
          const p = (r + ((tick * 0.015) % 1)) / 9;
          const y = horizon + Math.pow(p, 1.7) * (H - horizon);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(W, y);
          ctx.stroke();
        }
      }

      const me = currentPlayerRef.current;
      const myHeading = headingRef.current;
      const fovDeg = scopedRef.current && weapon === 'sniper' ? 28 : 60;
      const halfFov = fovDeg / 2;
      const aimX = W * 0.5;
      const aimY = H * 0.46;

      let enemyWithin50 = false;
      let lockedEnemy: { blocked: boolean } | null = null;

      const spriteEnemyMarker = getSprite('enemy_marker');
      const spriteTeamMarker = getSprite('player_marker');
      const spriteSoldier = getSprite('enemy_soldier');

      if (me.lat != null && me.lng != null) {
        const list = Object.values(playersRef.current);
        for (const p of list) {
          if (p.id === playerId || !p.alive || p.lat == null || p.lng == null) continue;
          const isTeammate = p.team === me.team;
          const distM = distanceMeters(me.lat, me.lng, p.lat, p.lng);
          const bearing = bearingDegrees(me.lat, me.lng, p.lat, p.lng);
          const relDeg = shortestAngleDiff(bearing, myHeading);

          if (!isTeammate && distM <= 50) {
            enemyWithin50 = true;
          }

          const wallBlocked = !isTeammate
            ? Boolean(findWallHitBetween(me.lat, me.lng, p.lat, p.lng, wallsRef.current))
            : false;

          if (!isTeammate && distM <= spec.rangeMeters) {
            const tol = computeAimToleranceDeg({
              distanceM: distM,
              targetCrouched: p.crouched,
              shooterAccuracyM: me.accuracy ?? 8,
              targetAccuracyM: p.accuracy ?? 8,
              weapon,
              scoped: scopedRef.current,
              aimAssist: settingsRef.current.aimAssist,
            });
            if (Math.abs(relDeg) <= tol) {
              lockedEnemy = { blocked: wallBlocked };
            }
          }

          // Inside Horizontal Camera FOV -> project onto AR Screen X
          if (Math.abs(relDeg) <= halfFov) {
            const screenX = W * (0.5 + relDeg / fovDeg);
            const distScale = Math.max(0.55, Math.min(1.4, 34 / Math.max(10, distM)));
            const markerSize = Math.round((p.crouched ? 38 : 50) * distScale);
            const screenY = H * 0.45 + (p.crouched ? 20 : 0);

            if (isTeammate) {
              if (spriteTeamMarker) {
                ctx.save();
                ctx.shadowColor = '#22C55E';
                ctx.shadowBlur = 14;
                ctx.drawImage(
                  spriteTeamMarker,
                  screenX - markerSize / 2,
                  screenY - markerSize / 2,
                  markerSize,
                  markerSize
                );
                ctx.restore();
              }
              const tag = `TEAM · ${p.name} · ${Math.round(distM)}m`;
              ctx.font = '700 10px "JetBrains Mono", monospace';
              const tw = ctx.measureText(tag).width + 12;
              ctx.fillStyle = 'rgba(6, 11, 20, 0.85)';
              ctx.fillRect(screenX - tw / 2, screenY - markerSize / 2 - 22, tw, 16);
              ctx.fillStyle = '#4ADE80';
              ctx.textAlign = 'center';
              ctx.fillText(tag, screenX, screenY - markerSize / 2 - 10);
            } else {
              // Glowing neon enemy_marker + soldier silhouette
              if (spriteSoldier && distM < 75) {
                ctx.save();
                ctx.globalAlpha = wallBlocked ? 0.35 : 0.7;
                const sw = markerSize * 1.15;
                const sh = markerSize * 1.45;
                ctx.drawImage(spriteSoldier, screenX - sw / 2, screenY - sh * 0.45, sw, sh);
                ctx.restore();
              }
              if (spriteEnemyMarker) {
                ctx.save();
                ctx.shadowColor = wallBlocked ? '#F59E0B' : '#F43F5E';
                ctx.shadowBlur = 18;
                ctx.drawImage(
                  spriteEnemyMarker,
                  screenX - markerSize / 2,
                  screenY - markerSize / 2,
                  markerSize,
                  markerSize
                );
                ctx.restore();
              }

              const tagColor = wallBlocked ? '#F59E0B' : '#F43F5E';
              const tag = wallBlocked
                ? `ENEMY · ${p.name} · WALL`
                : `ENEMY · ${p.name} · ${Math.round(distM)}m`;
              ctx.font = '700 10px "JetBrains Mono", monospace';
              const tw = ctx.measureText(tag).width + 12;
              const ty = screenY - markerSize / 2 - 24;
              ctx.fillStyle = 'rgba(6, 11, 20, 0.88)';
              ctx.fillRect(screenX - tw / 2, ty, tw, 16);
              ctx.fillStyle = tagColor;
              ctx.textAlign = 'center';
              ctx.fillText(tag, screenX, ty + 11.5);

              // HP Bar
              const bw = Math.max(46, markerSize);
              ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
              ctx.fillRect(screenX - bw / 2, ty + 18, bw, 4);
              ctx.fillStyle = wallBlocked ? '#F59E0B' : '#22D3EE';
              ctx.fillRect(screenX - bw / 2, ty + 18, bw * (p.hp / 100), 4);
            }
          } else if (!isTeammate) {
            // Outside FOV -> Edge Arrow pointing turn direction
            const onRight = relDeg > 0;
            const arrowX = onRight ? W - 18 : 18;
            const arrowY = Math.min(H * 0.65, Math.max(isLandscape ? 82 : 122, H * 0.42 + (Math.abs(relDeg) / 180) * 60));
            const label = onRight
              ? `${p.name} ${Math.round(distM)}m ▶`
              : `◀ ${p.name} ${Math.round(distM)}m`;
            ctx.save();
            ctx.font = '700 10px "JetBrains Mono", monospace';
            const tw = ctx.measureText(label).width + 14;
            const boxX = onRight ? arrowX - tw + 8 : arrowX - 8;
            ctx.fillStyle = 'rgba(244, 63, 94, 0.9)';
            ctx.beginPath();
            ctx.roundRect(boxX, arrowY - 10, tw, 20, 6);
            ctx.fill();
            ctx.fillStyle = '#FFFFFF';
            ctx.textAlign = 'center';
            ctx.fillText(label, boxX + tw / 2, arrowY + 3.5);
            ctx.restore();
          }
        }
      }

      let nextStatus: TacticalStatus = 'SCANNING';
      if (lockedEnemy) {
        nextStatus = lockedEnemy.blocked ? 'COVER / BLOCKED' : 'TARGET LOCKED';
      } else if (enemyWithin50) {
        nextStatus = 'ENEMY SPOTTED';
      }
      if (nextStatus !== statusRef.current) {
        statusRef.current = nextStatus;
        onStatusChange(nextStatus);
      }

      // Sniper Scope Vignette
      if (scopedRef.current && weapon === 'sniper') {
        ctx.save();
        ctx.fillStyle = 'rgba(4, 8, 16, 0.72)';
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.arc(aimX, aimY, Math.min(W, H) * 0.34, 0, Math.PI * 2, true);
        ctx.fill();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.8)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(aimX, aimY, Math.min(W, H) * 0.34, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Center Crosshair (always locked to phone's current heading)
      const spriteCrosshair = getSprite('crosshair');
      const chSize = 44 + spreadRef.current * 1.4;
      if (spriteCrosshair) {
        ctx.save();
        ctx.globalAlpha = 0.94;
        ctx.drawImage(spriteCrosshair, aimX - chSize / 2, aimY - chSize / 2, chSize, chSize);
        ctx.restore();
      }

      // Tracers
      const spriteTracer = getSprite('bullet_tracer');
      for (let i = tracersRef.current.length - 1; i >= 0; i--) {
        const tr = tracersRef.current[i];
        const dx = tr.endX - tr.startX;
        const dy = tr.endY - tr.startY;
        const len = Math.hypot(dx, dy);
        ctx.save();
        ctx.globalAlpha = tr.life;
        ctx.translate(tr.startX, tr.startY);
        ctx.rotate(Math.atan2(dy, dx));
        if (spriteTracer && !tr.blocked) {
          ctx.drawImage(spriteTracer, 0, -8, len, 16);
        } else {
          ctx.strokeStyle = tr.blocked ? '#F59E0B' : '#22D3EE';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(len, 0);
          ctx.stroke();
        }
        ctx.restore();
        tr.life -= 0.14;
        if (tr.life <= 0) tracersRef.current.splice(i, 1);
      }

      // Hit / Headshot markers
      const spriteHit = getSprite('hit_marker');
      const spriteHeadshot = getSprite('headshot_marker');
      for (let i = markersRef.current.length - 1; i >= 0; i--) {
        const m = markersRef.current[i];
        const spr = m.headshot ? spriteHeadshot : spriteHit;
        if (spr && !m.blocked) {
          ctx.save();
          ctx.globalAlpha = Math.min(1, m.life);
          const sz = m.headshot ? 54 : 42;
          ctx.drawImage(spr, m.x - sz / 2, m.y - sz / 2, sz, sz);
          ctx.restore();
        }
        m.life -= 0.055;
        if (m.life <= 0) markersRef.current.splice(i, 1);
      }

      // Sparks
      const spriteSpark = getSprite('spark');
      for (let i = sparksRef.current.length - 1; i >= 0; i--) {
        const s = sparksRef.current[i];
        s.x += s.vx;
        s.y += s.vy;
        s.vy += 0.1;
        if (spriteSpark) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, s.life);
          ctx.drawImage(spriteSpark, s.x - s.size / 2, s.y - s.size / 2, s.size, s.size);
          ctx.restore();
        }
        s.life -= 0.06;
        if (s.life <= 0) sparksRef.current.splice(i, 1);
      }

      // Player Gun + Muzzle Flash
      const spriteGun = getSprite('player_gun');
      const spriteFlash = getSprite('muzzle_flash');
      const gunW = isLandscape
        ? Math.min(205, W * 0.25, H * 0.45)
        : Math.min(190, W * 0.42);
      const gunH = gunW * 0.72;
      const gunX = (isLandscape ? W * 0.64 : W * 0.56) + gunKickRef.current * 10;
      const gunY = H - gunH * 0.92 + gunKickRef.current * 18 + (crouchedRef.current ? 12 : 0);

      if (muzzleFlashLifeRef.current > 0 && spriteFlash) {
        ctx.save();
        ctx.globalAlpha = muzzleFlashLifeRef.current;
        ctx.drawImage(spriteFlash, gunX - 24, gunY - 22, 68, 68);
        ctx.restore();
      }
      if (spriteGun) {
        ctx.save();
        ctx.translate(gunX + gunW * 0.5, gunY + gunH * 0.5);
        ctx.rotate(-gunKickRef.current * 0.08);
        ctx.drawImage(spriteGun, -gunW * 0.5, -gunH * 0.5, gunW, gunH);
        ctx.restore();
      }

      // Floating banners
      for (let i = bannersRef.current.length - 1; i >= 0; i--) {
        const b = bannersRef.current[i];
        b.y -= 0.75;
        ctx.save();
        ctx.globalAlpha = Math.min(1, b.life);
        ctx.font = '700 15px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#060B14';
        ctx.fillText(b.text, b.x + 1, b.y + 1);
        ctx.fillStyle = b.color;
        ctx.fillText(b.text, b.x, b.y);
        ctx.restore();
        b.life -= 0.025;
        if (b.life <= 0) bannersRef.current.splice(i, 1);
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
    };
  }, [cameraState, onStatusChange, playerId]);

  const fireIcon = getSpriteSrc('icon_fire');
  const reloadIcon = getSpriteSrc('icon_reload');
  const crouchIcon = getSpriteSrc('icon_crouch');
  const zoomScale = scoped && activeWeapon === 'sniper' ? 2.0 : 1;

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-[#060B14] select-none"
      style={{
        transform: `translate(${shakePx.x}px, ${shakePx.y}px)`,
      }}
    >
      <div
        className="absolute inset-0 transition-transform duration-150"
        style={{
          transform: `scale(${zoomScale})`,
          transformOrigin: '50% 46%',
        }}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            cameraState === 'live' ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />

        <canvas
          ref={canvasRef}
          onPointerDown={(e) => {
            dragStartXRef.current = e.clientX;
            triggerFire();
          }}
          onPointerMove={(e) => {
            if (dragStartXRef.current !== null && e.buttons === 1) {
              const dx = e.clientX - dragStartXRef.current;
              dragStartXRef.current = e.clientX;
              if (Math.abs(dx) > 0.5) {
                onNudgeHeading(dx * 0.28);
              }
            }
          }}
          onPointerUp={() => {
            dragStartXRef.current = null;
          }}
          onPointerCancel={() => {
            dragStartXRef.current = null;
          }}
          className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
        />
      </div>

      {/* Top-Left Compass / Heading Quick Turn & iOS Compass Unlock */}
      <div className="px-safe pointer-events-auto absolute top-28 left-3 z-20 flex flex-col gap-2 landscape:top-15 landscape:flex-row landscape:items-center landscape:gap-1.5">
        {compassPermissionNeeded && (
          <button
            type="button"
            onClick={onRequestCompassPermission}
            className="flex min-h-[36px] items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/20 px-2.5 py-1 text-[11px] font-semibold text-cyan-100 backdrop-blur-md"
          >
            <Compass className="h-3.5 w-3.5 shrink-0" />
            <span>Enable Compass</span>
          </button>
        )}

        <div className="flex items-center gap-1 rounded-xl border border-slate-700/80 bg-slate-900/80 p-1 backdrop-blur-md">
          <button
            type="button"
            onClick={() => onNudgeHeading(-15)}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-200 active:bg-cyan-500/30"
            title="Turn Left 15°"
          >
            ◀
          </button>
          <span className="px-1 font-mono-tabular text-[10px] font-bold text-cyan-300">
            {headingDeg}°
          </span>
          <button
            type="button"
            onClick={() => onNudgeHeading(15)}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-200 active:bg-cyan-500/30"
            title="Turn Right 15°"
          >
            ▶
          </button>
        </div>

        <div className="hidden items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/75 px-2 py-1 text-[10px] text-slate-400 sm:flex">
          <RotateCw className="h-3 w-3 text-cyan-400" />
          <span>Drag or turn phone to aim</span>
        </div>
      </div>

      {/* Camera badge */}
      <div className="pointer-events-none absolute top-28 right-3 z-20 flex items-center gap-1.5 rounded-xl border border-slate-700/70 bg-slate-900/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 backdrop-blur-md landscape:top-15">
        {cameraState === 'live' ? (
          <Video className="h-3.5 w-3.5 text-cyan-400" />
        ) : (
          <VideoOff className="h-3.5 w-3.5 text-amber-400" />
        )}
        <span>{cameraState === 'live' ? 'AR Cam BG' : 'Grid BG'}</span>
      </div>

      {/* Reload progress bar center */}
      {reloading && (
        <div className="pointer-events-none absolute top-1/2 left-1/2 z-30 -translate-x-1/2 translate-y-12 rounded-xl border border-cyan-400/50 bg-slate-950/90 px-4 py-2 text-center backdrop-blur-md">
          <div className="font-mono-tabular text-xs font-bold text-cyan-200">
            RELOADING... {Math.round(reloadProgress * 100)}%
          </div>
          <div className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-cyan-400 transition-all duration-75"
              style={{ width: `${Math.round(reloadProgress * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Thumb Controls */}
      <div className="px-safe pointer-events-auto absolute right-3 bottom-36 left-3 z-20 flex items-end justify-between gap-2 landscape:bottom-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleCrouch}
            className={`flex h-13 w-13 items-center justify-center rounded-2xl border backdrop-blur-md transition-all active:scale-95 ${
              crouched
                ? 'border-amber-400 bg-amber-500/25 shadow-lg shadow-amber-500/15'
                : 'border-slate-700 bg-slate-900/85'
            }`}
            title="Crouch / Cover"
          >
            {crouchIcon ? (
              <img src={crouchIcon} alt="Crouch" className="h-8 w-8 object-contain" />
            ) : (
              <span className="text-[10px] font-bold">CROUCH</span>
            )}
          </button>

          {activeWeapon === 'sniper' && (
            <button
              type="button"
              onClick={() => setScoped((s) => !s)}
              className={`flex h-13 items-center gap-1 rounded-2xl border px-3 text-xs font-bold backdrop-blur-md transition-all active:scale-95 ${
                scoped
                  ? 'border-cyan-400 bg-cyan-500/25 text-cyan-100'
                  : 'border-slate-700 bg-slate-900/85 text-slate-200'
              }`}
            >
              <ZoomIn className="h-4 w-4" />
              <span>2x</span>
            </button>
          )}
        </div>

        <div className="flex items-end gap-2.5">
          <button
            type="button"
            onClick={onReload}
            disabled={reloading || weaponReserve <= 0}
            className="flex h-13 w-13 flex-col items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/85 backdrop-blur-md active:scale-95 disabled:opacity-40"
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
            onPointerDown={startFireHold}
            onPointerUp={stopAutoFire}
            onPointerCancel={stopAutoFire}
            onPointerLeave={stopAutoFire}
            disabled={!canFire || reloading || weaponMag <= 0}
            className={`flex h-18 w-18 items-center justify-center rounded-full border-2 shadow-xl transition-transform active:scale-90 ${
              !canFire || reloading || weaponMag <= 0
                ? 'border-slate-700 bg-slate-800/80 opacity-50'
                : 'border-rose-300 bg-rose-500/90 shadow-rose-500/35'
            }`}
            aria-label="Fire Weapon"
          >
            {fireIcon ? (
              <img src={fireIcon} alt="Fire" className="h-11 w-11 object-contain" />
            ) : (
              <span className="font-display text-lg font-bold text-white">FIRE</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
