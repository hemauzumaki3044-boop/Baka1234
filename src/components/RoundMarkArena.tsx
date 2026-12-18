import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, ZoomIn } from 'lucide-react';
import type {
  HitZone,
  LootItem,
  PlayerState,
  TacticalStatus,
  UserSettings,
  WeaponId,
} from '../types/game';
import { getSprite, getSpriteSrc } from '../utils/assets';
import { soundEngine } from '../utils/soundEngine';
import {
  WEAPON_SPECS,
  computeWeaponDamage,
  resolveHitZone,
} from '../modules/weapons';

interface RoundTarget {
  id: string;
  angle: number;
  angularSpeed: number;
  ringNorm: number;
  radiusPx: number;
  hp: number;
  maxHp: number;
  playerId?: string;
  label: string;
  crouched: boolean;
  armorLevel: 0 | 1 | 2 | 3;
  helmetLevel: 0 | 1 | 2 | 3;
  isSoldier: boolean;
}

interface CoverArc {
  angle: number;
  span: number;
  ringNorm: number;
  speed: number;
}

interface TracerEffect {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  blocked: boolean;
  life: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

interface MarkerFx {
  x: number;
  y: number;
  headshot: boolean;
  life: number;
}

interface Banner {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}

interface RoundMarkArenaProps {
  opponents: PlayerState[];
  loot: LootItem[];
  onPickupLoot: (item: LootItem) => void;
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
  onFireResult: (opts: {
    targetId: string | null;
    weapon: WeaponId;
    hitZone: HitZone;
    clientBlocked: boolean;
    reason: string;
    damage: number;
  }) => void;
  onLocalScore: (points: number, isKill?: boolean, dmg?: number) => void;
  onStatusChange: (status: TacticalStatus) => void;
  onHeadingChange?: (headingDeg: number) => void;
  canFire: boolean;
}

export const RoundMarkArena: React.FC<RoundMarkArenaProps> = ({
  opponents,
  loot,
  onPickupLoot,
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
  onFireResult,
  onLocalScore,
  onStatusChange,
  onHeadingChange,
  canFire,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [scoped, setScoped] = useState(false);
  const [shakePx, setShakePx] = useState({ x: 0, y: 0 });

  const aimRef = useRef({ x: 0.5, y: 0.48 });
  const spreadRef = useRef(8);
  const gunKickRef = useRef(0);
  const muzzleLifeRef = useRef(0);
  const lastShotAtRef = useRef(0);
  const autoFireTimerRef = useRef<number | null>(null);
  const gyroBaseRef = useRef<{ beta: number; gamma: number } | null>(null);
  const targetsRef = useRef<RoundTarget[]>([]);
  const coverArcsRef = useRef<CoverArc[]>([
    { angle: 0.4, span: 0.8, ringNorm: 0.46, speed: 0.011 },
    { angle: 3.5, span: 0.72, ringNorm: 0.72, speed: -0.008 },
  ]);
  const beamsRef = useRef<TracerEffect[]>([]);
  const sparksRef = useRef<Spark[]>([]);
  const markersRef = useRef<MarkerFx[]>([]);
  const bannersRef = useRef<Banner[]>([]);
  const opponentsRef = useRef(opponents);
  const lootRef = useRef(loot);
  const canFireRef = useRef(canFire);
  const activeWeaponRef = useRef(activeWeapon);
  const crouchedRef = useRef(crouched);
  const scopedRef = useRef(scoped);
  const settingsRef = useRef(settings);
  const statusRef = useRef<TacticalStatus>('SCANNING');

  opponentsRef.current = opponents;
  lootRef.current = loot;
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

  const initTargets = useCallback(() => {
    const liveOpps = opponentsRef.current.filter((o) => o.alive);
    const list: RoundTarget[] = [];
    const count = Math.max(3, liveOpps.length);
    for (let i = 0; i < count; i++) {
      const opp = liveOpps[i];
      list.push({
        id: opp ? opp.id : `ring_target_${i}`,
        playerId: opp?.id,
        label: opp ? opp.name : `MARK-0${i + 1}`,
        angle: (i * Math.PI * 2) / count,
        angularSpeed: (i % 2 === 0 ? 1 : -1) * (0.011 + i * 0.0035),
        ringNorm: i === 0 ? 0.28 : i === 1 ? 0.52 : 0.74,
        radiusPx: 26,
        hp: opp ? opp.hp : 100,
        maxHp: 100,
        crouched: opp ? opp.crouched : false,
        armorLevel: opp?.armorLevel ?? 0,
        helmetLevel: opp?.helmetLevel ?? 0,
        isSoldier: i % 2 === 0,
      });
    }
    targetsRef.current = list;
  }, []);

  useEffect(() => {
    initTargets();
  }, [initTargets]);

  useEffect(() => {
    if (!gyroEnabled && !onHeadingChange) {
      gyroBaseRef.current = null;
      return;
    }
    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.alpha != null && onHeadingChange) {
        onHeadingChange(Math.round((360 - e.alpha) % 360));
      }
      if (!gyroEnabled || e.beta == null || e.gamma == null) return;
      if (!gyroBaseRef.current) {
        gyroBaseRef.current = { beta: e.beta, gamma: e.gamma };
        return;
      }
      aimRef.current = {
        x: Math.min(0.9, Math.max(0.1, 0.5 + (e.gamma - gyroBaseRef.current.gamma) / 35)),
        y: Math.min(0.84, Math.max(0.14, 0.48 + (e.beta - gyroBaseRef.current.beta) / 35)),
      };
    };
    window.addEventListener('deviceorientation', handleOrientation);
    return () => window.removeEventListener('deviceorientation', handleOrientation);
  }, [gyroEnabled, onHeadingChange]);

  const toggleGyro = async () => {
    soundEngine.unlock();
    if (!gyroEnabled) {
      const DOE = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof DOE?.requestPermission === 'function') {
        try {
          const perm = await DOE.requestPermission();
          if (perm !== 'granted') return;
        } catch {
          return;
        }
      }
      gyroBaseRef.current = null;
      setGyroEnabled(true);
    } else {
      setGyroEnabled(false);
    }
  };

  const normalizeAngle = (a: number) => {
    let res = a % (Math.PI * 2);
    if (res < 0) res += Math.PI * 2;
    return res;
  };

  const angleInArc = (ang: number, start: number, span: number) => {
    const a = normalizeAngle(ang);
    const s = normalizeAngle(start);
    const end = s + span;
    if (end <= Math.PI * 2) return a >= s && a <= end;
    return a >= s || a <= end - Math.PI * 2;
  };

  const fireAt = useCallback(
    (normX?: number, normY?: number) => {
      soundEngine.unlock();
      if (!canFireRef.current) return;

      const canvas = canvasRef.current;
      if (!canvas) return;
      const W = canvas.width;
      const H = canvas.height;
      const isLandscape = W > H;
      const cx = W * 0.5;
      const cy = isLandscape ? H * 0.45 : H * 0.48;
      const maxR = isLandscape ? Math.min(W, H) * 0.31 : Math.min(W, H) * 0.39;

      const ax = normX ?? aimRef.current.x;
      const ay = normY ?? aimRef.current.y;
      const px = ax * W;
      const py = ay * H;

      // 1. Check if tap was directly on an uncollected Loot Drop in Round Mode!
      if (normX !== undefined && normY !== undefined) {
        for (const item of lootRef.current) {
          if (item.collected) continue;
          const lx = cx + Math.cos(item.roundAngle) * item.roundRing * maxR;
          const ly = cy + Math.sin(item.roundAngle) * item.roundRing * maxR;
          if (Math.hypot(px - lx, py - ly) <= 24) {
            onPickupLoot(item);
            bannersRef.current.push({
              x: lx,
              y: ly - 18,
              text: 'LOOT COLLECTED',
              color: '#22D3EE',
              life: 1.2,
            });
            return;
          }
        }
      }

      const weapon = activeWeaponRef.current;
      const spec = WEAPON_SPECS[weapon];
      const now = Date.now();
      if (now - lastShotAtRef.current < spec.fireRateMs) return;
      if (!onConsumeRound()) return;
      lastShotAtRef.current = now;

      aimRef.current = { x: ax, y: ay };
      gunKickRef.current = 1;
      muzzleLifeRef.current = 1;
      spreadRef.current = Math.min(30, spreadRef.current + spec.spreadPerShot);

      const shakeAmt = weapon === 'sniper' ? 6 : 2.8;
      setShakePx({
        x: (Math.random() - 0.5) * shakeAmt * 2,
        y: (Math.random() - 0.5) * shakeAmt * 2,
      });
      window.setTimeout(() => setShakePx({ x: 0, y: 0 }), 70);

      soundEngine.playWeaponFire(weapon);

      const dx = px - cx;
      const dy = py - cy;
      const tapDist = Math.hypot(dx, dy);
      const tapAngle = Math.atan2(dy, dx);

      let hitCoverArc = false;
      for (const arc of coverArcsRef.current) {
        const arcR = arc.ringNorm * maxR;
        if (
          Math.abs(tapDist - arcR) < 16 &&
          angleInArc(tapAngle, arc.angle, arc.span)
        ) {
          hitCoverArc = true;
          break;
        }
      }

      let hitTarget: RoundTarget | null = null;
      let hitTargetY = 0;
      let hitTargetR = 26;
      for (const t of targetsRef.current) {
        const tx = cx + Math.cos(t.angle) * t.ringNorm * maxR;
        const ty = cy + Math.sin(t.angle) * t.ringNorm * maxR;
        const effR = t.crouched ? t.radiusPx * 0.65 : t.radiusPx;
        if (Math.hypot(px - tx, py - ty) <= effR + 10) {
          hitTarget = t;
          hitTargetY = ty;
          hitTargetR = effR;
          break;
        }
      }

      const startX = W * 0.7;
      const startY = H * 0.88;

      if (hitCoverArc || !hitTarget) {
        beamsRef.current.push({
          sx: startX,
          sy: startY,
          ex: px,
          ey: py,
          blocked: true,
          life: 1,
        });
        const sparkCount = settingsRef.current.graphicsQuality === 'low' ? 4 : 10;
        for (let i = 0; i < sparkCount; i++) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 1.5 + Math.random() * 4;
          sparksRef.current.push({
            x: px,
            y: py,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            life: 1,
          });
        }
        if (hitCoverArc) {
          bannersRef.current.push({
            x: px,
            y: Math.max(85, py - 24),
            text: 'NO DAMAGE - COVER!',
            color: '#F59E0B',
            life: 1.25,
          });
          soundEngine.playBlockedWall();
        }
        onFireResult({
          targetId: hitTarget?.playerId || null,
          weapon,
          hitZone: 'body',
          clientBlocked: true,
          reason: hitCoverArc ? 'NO DAMAGE - COVER!' : 'MISSED RING',
          damage: 0,
        });
        return;
      }

      // Hit target -> resolve Headshot / Body / Legs + Armor/Helmet mitigation
      const hitZone = resolveHitZone(
        py,
        hitTargetY - hitTargetR,
        hitTargetR * 2
      );
      const isHeadshot = hitZone === 'head';
      const dmg = computeWeaponDamage({
        weapon,
        hitZone,
        armorLevel: hitTarget.armorLevel,
        helmetLevel: hitTarget.helmetLevel,
      });

      hitTarget.hp = Math.max(0, hitTarget.hp - dmg);
      const killed = hitTarget.hp === 0;

      beamsRef.current.push({
        sx: startX,
        sy: startY,
        ex: px,
        ey: py,
        blocked: false,
        life: 1,
      });

      markersRef.current.push({
        x: px,
        y: py,
        headshot: isHeadshot,
        life: 1,
      });

      const sparkCount = settingsRef.current.graphicsQuality === 'low' ? 5 : 14;
      for (let i = 0; i < sparkCount; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 2 + Math.random() * 5;
        sparksRef.current.push({
          x: px,
          y: py,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 1,
        });
      }

      bannersRef.current.push({
        x: px,
        y: Math.max(85, py - 24),
        text: killed
          ? 'ELIMINATED +100'
          : isHeadshot
            ? `HEADSHOT -${dmg}`
            : `HIT -${dmg}`,
        color: isHeadshot ? '#F43F5E' : '#22D3EE',
        life: 1.25,
      });

      if (killed) {
        soundEngine.playExplosion();
        hitTarget.hp = 100;
        hitTarget.angle += Math.PI * 0.85;
      } else {
        soundEngine.playHit(isHeadshot);
      }

      onLocalScore(killed ? 100 : dmg, killed, dmg);
      onFireResult({
        targetId: hitTarget.playerId || null,
        weapon,
        hitZone,
        clientBlocked: false,
        reason: isHeadshot ? 'HEADSHOT' : 'ENEMY HIT',
        damage: dmg,
      });
    },
    [onConsumeRound, onFireResult, onLocalScore, onPickupLoot]
  );

  const stopAutoFire = useCallback(() => {
    if (autoFireTimerRef.current !== null) {
      window.clearInterval(autoFireTimerRef.current);
      autoFireTimerRef.current = null;
    }
  }, []);

  const startFireHold = useCallback(() => {
    fireAt();
    const spec = WEAPON_SPECS[activeWeaponRef.current];
    if (spec.auto) {
      stopAutoFire();
      autoFireTimerRef.current = window.setInterval(() => {
        fireAt();
      }, spec.fireRateMs);
    }
  }, [fireAt, stopAutoFire]);

  useEffect(() => {
    return () => stopAutoFire();
  }, [stopAutoFire]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let sweep = 0;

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

    const render = () => {
      sweep += 0.025;
      const W = canvas.width;
      const H = canvas.height;
      const isLandscape = W > H;
      const cx = W * 0.5;
      const cy = isLandscape ? H * 0.45 : H * 0.48;
      const maxR = isLandscape ? Math.min(W, H) * 0.31 : Math.min(W, H) * 0.39;

      const weapon = activeWeaponRef.current;
      const spec = WEAPON_SPECS[weapon];
      spreadRef.current +=
        ((crouchedRef.current ? spec.baseSpread * 0.65 : spec.baseSpread) -
          spreadRef.current) *
        0.12;
      gunKickRef.current = Math.max(0, gunKickRef.current - 0.12);
      muzzleLifeRef.current = Math.max(0, muzzleLifeRef.current - 0.25);

      ctx.fillStyle = '#060B14';
      ctx.fillRect(0, 0, W, H);

      // Concentric Radar / Round Mark Rings
      const rings = [0.28, 0.52, 0.74, 1.0];
      rings.forEach((norm, idx) => {
        ctx.strokeStyle =
          idx === 0 ? 'rgba(244, 63, 94, 0.45)' : 'rgba(34, 211, 238, 0.25)';
        ctx.lineWidth = idx === 3 ? 2 : 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * norm, 0, Math.PI * 2);
        ctx.stroke();
      });

      // Radar sweep
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(sweep);
      const grad = ctx.createRadialGradient(0, 0, 10, 0, 0, maxR);
      grad.addColorStop(0, 'rgba(34, 211, 238, 0.02)');
      grad.addColorStop(1, 'rgba(34, 211, 238, 0.15)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, maxR, -0.32, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Cover Shield Arcs using wall_block accent
      const wallSprite = getSprite('wall_block');
      for (const arc of coverArcsRef.current) {
        arc.angle += arc.speed;
        const r = arc.ringNorm * maxR;
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, cy, r, arc.angle, arc.angle + arc.span);
        ctx.stroke();

        if (wallSprite) {
          const mid = arc.angle + arc.span / 2;
          const wx = cx + Math.cos(mid) * r;
          const wy = cy + Math.sin(mid) * r;
          ctx.drawImage(wallSprite, wx - 14, wy - 10, 28, 20);
        }
      }

      // Render Loot Drops on Round Radar (Tap to pick up)
      for (const item of lootRef.current) {
        if (item.collected) continue;
        const lx = cx + Math.cos(item.roundAngle) * item.roundRing * maxR;
        const ly = cy + Math.sin(item.roundAngle) * item.roundRing * maxR;
        const sprKey =
          item.type === 'rifle' || item.type === 'sniper'
            ? 'ammo_box'
            : item.type;
        const spr = getSprite(sprKey);
        const sz = item.isAirdrop ? 30 : 22;
        if (spr) {
          ctx.drawImage(spr, lx - sz / 2, ly - sz / 2, sz, sz);
        }
      }

      // Targets using enemy_soldier & enemy_drone sprites
      const spriteSoldier = getSprite('enemy_soldier');
      const spriteDrone = getSprite('enemy_drone');
      const liveOpps = opponentsRef.current;
      const ax = aimRef.current.x * W;
      const ay = aimRef.current.y * H;
      let locked = false;

      for (const t of targetsRef.current) {
        t.angle += t.angularSpeed * (crouchedRef.current ? 0.8 : 1);
        if (t.playerId) {
          const match = liveOpps.find((o) => o.id === t.playerId);
          if (match) {
            t.hp = match.hp;
            t.crouched = match.crouched;
            t.armorLevel = match.armorLevel;
            t.helmetLevel = match.helmetLevel;
          }
        }
        const tx = cx + Math.cos(t.angle) * t.ringNorm * maxR;
        const ty = cy + Math.sin(t.angle) * t.ringNorm * maxR;
        const effR = t.crouched ? t.radiusPx * 0.65 : t.radiusPx;
        const hovered = Math.hypot(ax - tx, ay - ty) <= effR + 10;
        if (hovered) locked = true;

        const spr = t.isSoldier ? spriteSoldier : spriteDrone;
        const sz = effR * 2.1;
        if (spr) {
          ctx.drawImage(spr, tx - sz / 2, ty - sz / 2, sz, sz);
        }

        ctx.fillStyle = '#E2E8F0';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(
          t.crouched ? `${t.label} [CROUCH]` : t.label,
          tx,
          ty - effR - 8
        );

        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(tx - 20, ty - effR - 5, 40, 3);
        ctx.fillStyle = hovered ? '#22D3EE' : '#F43F5E';
        ctx.fillRect(tx - 20, ty - effR - 5, 40 * (t.hp / t.maxHp), 3);
      }

      const nextStatus: TacticalStatus = locked ? 'TARGET LOCKED' : 'ENEMY SPOTTED';
      if (nextStatus !== statusRef.current) {
        statusRef.current = nextStatus;
        onStatusChange(nextStatus);
      }

      // Crosshair sprite
      const spriteCrosshair = getSprite('crosshair');
      const chSz = 38 + spreadRef.current * 1.2;
      if (spriteCrosshair) {
        ctx.drawImage(spriteCrosshair, ax - chSz / 2, ay - chSz / 2, chSz, chSz);
      }

      // Bullet Tracers
      const spriteTracer = getSprite('bullet_tracer');
      for (let i = beamsRef.current.length - 1; i >= 0; i--) {
        const b = beamsRef.current[i];
        const dx = b.ex - b.sx;
        const dy = b.ey - b.sy;
        const len = Math.hypot(dx, dy);
        ctx.save();
        ctx.globalAlpha = b.life;
        ctx.translate(b.sx, b.sy);
        ctx.rotate(Math.atan2(dy, dx));
        if (spriteTracer && !b.blocked) {
          ctx.drawImage(spriteTracer, 0, -7, len, 14);
        } else {
          ctx.strokeStyle = b.blocked ? '#F59E0B' : '#22D3EE';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(len, 0);
          ctx.stroke();
        }
        ctx.restore();
        b.life -= 0.14;
        if (b.life <= 0) beamsRef.current.splice(i, 1);
      }

      // Hit / Headshot markers
      const spriteHit = getSprite('hit_marker');
      const spriteHead = getSprite('headshot_marker');
      for (let i = markersRef.current.length - 1; i >= 0; i--) {
        const m = markersRef.current[i];
        const spr = m.headshot ? spriteHead : spriteHit;
        if (spr) {
          ctx.save();
          ctx.globalAlpha = Math.min(1, m.life);
          const sz = m.headshot ? 48 : 36;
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
        if (spriteSpark) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, s.life);
          ctx.drawImage(spriteSpark, s.x - 5, s.y - 5, 10, 10);
          ctx.restore();
        }
        s.life -= 0.06;
        if (s.life <= 0) sparksRef.current.splice(i, 1);
      }

      // Player Gun & Muzzle Flash
      const spriteGun = getSprite('player_gun');
      const spriteFlash = getSprite('muzzle_flash');
      const gunW = isLandscape
        ? Math.min(190, W * 0.24, H * 0.42)
        : Math.min(180, W * 0.4);
      const gunH = gunW * 0.72;
      const gunX = (isLandscape ? W * 0.64 : W * 0.56) + gunKickRef.current * 9;
      const gunY = H - gunH * 0.92 + gunKickRef.current * 16;

      if (muzzleLifeRef.current > 0 && spriteFlash) {
        ctx.save();
        ctx.globalAlpha = muzzleLifeRef.current;
        ctx.drawImage(spriteFlash, gunX - 20, gunY - 18, 60, 60);
        ctx.restore();
      }
      if (spriteGun) {
        ctx.drawImage(spriteGun, gunX, gunY, gunW, gunH);
      }

      // Floating banners
      for (let i = bannersRef.current.length - 1; i >= 0; i--) {
        const b = bannersRef.current[i];
        b.y -= 0.7;
        ctx.save();
        ctx.globalAlpha = Math.min(1, b.life);
        ctx.font = '700 14px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = b.color;
        ctx.fillText(b.text, b.x, b.y);
        ctx.restore();
        b.life -= 0.025;
        if (b.life <= 0) bannersRef.current.splice(i, 1);
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
    };
  }, [onStatusChange]);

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
        className="h-full w-full transition-transform duration-150"
        style={{
          transform: `scale(${zoomScale})`,
          transformOrigin: `${aimRef.current.x * 100}% ${aimRef.current.y * 100}%`,
        }}
      >
        <canvas
          ref={canvasRef}
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            fireAt(
              (e.clientX - rect.left) / rect.width,
              (e.clientY - rect.top) / rect.height
            );
          }}
          onPointerMove={(e) => {
            if (gyroEnabled || e.buttons === 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            aimRef.current = {
              x: (e.clientX - rect.left) / rect.width,
              y: (e.clientY - rect.top) / rect.height,
            };
          }}
          className="h-full w-full cursor-crosshair touch-none"
        />
      </div>

      <div className="px-safe pointer-events-auto absolute top-28 left-3 z-20 flex flex-col gap-2 landscape:top-15">
        <button
          type="button"
          onClick={toggleGyro}
          className={`flex min-h-[40px] items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-md transition-colors landscape:min-h-[34px] landscape:px-2 landscape:text-[10px] ${
            gyroEnabled
              ? 'border-cyan-400/60 bg-cyan-500/25 text-cyan-100'
              : 'border-slate-700/80 bg-slate-900/80 text-slate-300'
          }`}
        >
          <Compass className="h-3.5 w-3.5 shrink-0" />
          <span>{gyroEnabled ? 'Gyro ON' : 'Gyro OFF'}</span>
        </button>
      </div>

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

      <div className="px-safe pointer-events-auto absolute right-3 bottom-36 left-3 z-20 flex items-end justify-between gap-2 landscape:bottom-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleCrouch}
            className={`flex h-13 w-13 items-center justify-center rounded-2xl border backdrop-blur-md transition-all active:scale-95 ${
              crouched
                ? 'border-amber-400 bg-amber-500/25'
                : 'border-slate-700 bg-slate-900/85'
            }`}
            title="Crouch / Cover"
          >
            {crouchIcon && (
              <img src={crouchIcon} alt="Crouch" className="h-8 w-8 object-contain" />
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
            {fireIcon && (
              <img src={fireIcon} alt="Fire" className="h-11 w-11 object-contain" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
