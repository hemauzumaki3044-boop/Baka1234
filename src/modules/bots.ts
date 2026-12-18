import type { CombatEvent, LootItem, PlayerState, RoomState, WeaponId } from '../types/game.ts';
import { distanceMeters, findWallHitBetween } from '../utils/geometry.ts';
import { computeWeaponDamage, getWeaponDisplayLabel } from './weapons.ts';

function moveToward(
  lat: number,
  lng: number,
  targetLat: number,
  targetLng: number,
  stepMeters: number
): { lat: number; lng: number; heading: number } {
  const dist = distanceMeters(lat, lng, targetLat, targetLng);
  if (dist < 0.5) {
    return { lat, lng, heading: 0 };
  }
  const frac = Math.min(1, stepMeters / dist);
  const nextLat = lat + (targetLat - lat) * frac;
  const nextLng = lng + (targetLng - lng) * frac;
  const heading =
    ((Math.atan2(targetLng - lng, targetLat - lat) * 180) / Math.PI + 360) % 360;
  return { lat: nextLat, lng: nextLng, heading };
}

export interface BotTickResult {
  nextPlayers: Record<string, PlayerState>;
  nextLoot: LootItem[];
  combatEvents: CombatEvent[];
  playerDamaged: boolean;
  killFeedAdditions: RoomState['killFeed'];
}

export function stepBotsAI(
  room: RoomState,
  lastBotShotTimes: Record<string, number>,
  now = Date.now()
): BotTickResult {
  const nextPlayers: Record<string, PlayerState> = { ...room.players };
  const nextLoot = room.loot.map((item) => ({ ...item }));
  const combatEvents: CombatEvent[] = [];
  const killFeedAdditions: RoomState['killFeed'] = [];
  let playerDamaged = false;

  const allPlayers = Object.values(nextPlayers);

  for (const bot of allPlayers) {
    if (!bot.isBot || !bot.alive) continue;
    if (bot.lat == null || bot.lng == null) continue;

    // Knocked bots crawl slowly toward safe zone and wait for revive
    if (bot.knocked) {
      const moved = moveToward(
        bot.lat,
        bot.lng,
        room.safeZone.centerLat,
        room.safeZone.centerLng,
        0.9
      );
      nextPlayers[bot.id] = {
        ...bot,
        lat: moved.lat,
        lng: moved.lng,
        crouched: true,
        lastUpdated: now,
      };
      continue;
    }

    const distToZoneCenter = distanceMeters(
      bot.lat,
      bot.lng,
      room.safeZone.centerLat,
      room.safeZone.centerLng
    );

    // 1. Heal if injured and carrying medkits
    let currentHp = bot.hp;
    let currentMedkits = bot.medkits;
    if (currentHp < 55 && currentMedkits > 0 && Math.random() < 0.28) {
      currentHp = Math.min(100, currentHp + 45);
      currentMedkits -= 1;
    }

    // 2. Check if an ally is knocked nearby -> move to revive
    const knockedAlly = Object.values(nextPlayers).find(
      (p) =>
        p.id !== bot.id &&
        p.team === bot.team &&
        p.alive &&
        p.knocked &&
        p.lat != null &&
        p.lng != null
    );

    let targetLat = bot.lat;
    let targetLng = bot.lng;
    let crouched = bot.crouched;
    const speedMeters = crouched ? 1.4 : 2.6;

    if (distToZoneCenter > room.safeZone.radiusMeters * 0.85) {
      // Sprint toward next safe zone center
      targetLat = room.safeZone.nextCenterLat;
      targetLng = room.safeZone.nextCenterLng;
      crouched = false;
    } else if (knockedAlly && knockedAlly.lat != null && knockedAlly.lng != null) {
      const dAlly = distanceMeters(bot.lat, bot.lng, knockedAlly.lat, knockedAlly.lng);
      targetLat = knockedAlly.lat;
      targetLng = knockedAlly.lng;
      if (dAlly <= 4.5) {
        crouched = true;
        // Ally bot revives knocked teammate after brief crawl
        if (Math.random() < 0.25) {
          nextPlayers[knockedAlly.id] = {
            ...knockedAlly,
            knocked: false,
            hp: 40,
            bleedOutTimer: 0,
            reviverId: null,
            lastUpdated: now,
          };
        }
      }
    } else {
      // Look for nearby uncollected loot within 40m
      let nearestLoot: LootItem | null = null;
      let nearestLootDist = 40;
      for (const l of nextLoot) {
        if (l.collected) continue;
        const d = distanceMeters(bot.lat, bot.lng, l.lat, l.lng);
        if (d < nearestLootDist) {
          nearestLootDist = d;
          nearestLoot = l;
        }
      }

      if (nearestLoot) {
        targetLat = nearestLoot.lat;
        targetLng = nearestLoot.lng;
        if (nearestLootDist <= 8) {
          nearestLoot.collected = true;
          if (nearestLoot.type === 'medkit') currentMedkits += 1;
          else if (nearestLoot.type === 'armor')
            bot.armorLevel = Math.max(bot.armorLevel, nearestLoot.level ?? 1) as 0 | 1 | 2 | 3;
          else if (nearestLoot.type === 'helmet')
            bot.helmetLevel = Math.max(bot.helmetLevel, nearestLoot.level ?? 1) as 0 | 1 | 2 | 3;
          else if (nearestLoot.type === 'rifle') bot.weapon = 'rifle';
          else if (nearestLoot.type === 'sniper' || nearestLoot.type === 'loot_drop') {
            bot.weapon = 'sniper';
            bot.armorLevel = Math.max(bot.armorLevel, 2) as 0 | 1 | 2 | 3;
          }
        }
      } else {
        // Patrol tactically around safe zone / walls
        const jitterLat = (Math.random() - 0.5) * 0.00018;
        const jitterLng = (Math.random() - 0.5) * 0.00018;
        targetLat = bot.lat + jitterLat;
        targetLng = bot.lng + jitterLng;
        // Bots take cover near walls or crouch intermittently
        const nearWall = room.walls.some(
          (w) => distanceMeters(bot.lat!, bot.lng!, w.lat, w.lng) < 18
        );
        if (nearWall && Math.random() < 0.35) {
          crouched = !crouched;
        } else if (Math.random() < 0.12) {
          crouched = !crouched;
        }
      }
    }

    const moved = moveToward(bot.lat, bot.lng, targetLat, targetLng, speedMeters);
    nextPlayers[bot.id] = {
      ...bot,
      hp: currentHp,
      medkits: currentMedkits,
      lat: moved.lat,
      lng: moved.lng,
      heading: moved.heading,
      crouched,
      lastUpdated: now,
    };

    // 3. Shoot at nearest visible enemy with realistic reaction delay
    const fireIntervalMs =
      bot.weapon === 'rifle' ? 2400 : bot.weapon === 'sniper' ? 3800 : 2800;
    const lastShot = lastBotShotTimes[bot.id] ?? 0;
    if (now - lastShot < fireIntervalMs) continue;

    const enemies = Object.values(nextPlayers).filter(
      (p) =>
        p.id !== bot.id &&
        p.team !== bot.team &&
        p.alive &&
        !p.knocked &&
        p.lat != null &&
        p.lng != null
    );

    if (enemies.length === 0) continue;

    let closestEnemy: PlayerState | null = null;
    let closestDist = 90; // engagement range 90m
    for (const e of enemies) {
      const d = distanceMeters(moved.lat, moved.lng, e.lat!, e.lng!);
      if (d < closestDist) {
        closestDist = d;
        closestEnemy = e;
      }
    }

    if (!closestEnemy || Math.random() > 0.58) continue;

    lastBotShotTimes[bot.id] = now;

    // Cover check: wall between bot & target = 0 damage
    const wallHit = findWallHitBetween(
      moved.lat,
      moved.lng,
      closestEnemy.lat!,
      closestEnemy.lng!,
      room.walls
    );

    if (wallHit) {
      combatEvents.push({
        id: `bot_evt_${now}_${bot.id}`,
        shooterId: bot.id,
        shooterName: bot.name,
        targetId: closestEnemy.id,
        targetName: closestEnemy.name,
        blocked: true,
        reason: 'SHOT BLOCKED BY WALL',
        damage: 0,
        weapon: bot.weapon,
        mode: 'map',
        shooterLat: moved.lat,
        shooterLng: moved.lng,
        impactLat: wallHit.hitPoint[0],
        impactLng: wallHit.hitPoint[1],
        timestamp: now,
      });
      continue;
    }

    // Crouch smaller hitbox means bots miss 45% of shots when target is crouched
    if (closestEnemy.crouched && Math.random() < 0.45) {
      combatEvents.push({
        id: `bot_evt_${now}_${bot.id}`,
        shooterId: bot.id,
        shooterName: bot.name,
        targetId: closestEnemy.id,
        targetName: closestEnemy.name,
        blocked: true,
        reason: 'NO DAMAGE - COVER!',
        damage: 0,
        weapon: bot.weapon,
        mode: 'map',
        shooterLat: moved.lat,
        shooterLng: moved.lng,
        impactLat: closestEnemy.lat,
        impactLng: closestEnemy.lng,
        timestamp: now,
      });
      continue;
    }

    const hitZone = Math.random() < 0.16 ? 'head' : Math.random() < 0.72 ? 'body' : 'legs';
    const rawDmg = computeWeaponDamage({
      weapon: bot.weapon as WeaponId,
      hitZone,
      armorLevel: closestEnemy.armorLevel,
      helmetLevel: closestEnemy.helmetLevel,
    });
    // Scale bot damage slightly for balanced mobile play
    const dealt = Math.max(6, Math.round(rawDmg * 0.48));
    const nextHp = Math.max(0, closestEnemy.hp - dealt);

    const standingAllies = Object.values(nextPlayers).filter(
      (p) =>
        p.id !== closestEnemy!.id &&
        p.team === closestEnemy!.team &&
        p.alive &&
        !p.knocked
    );

    let knocked = false;
    let killed = false;
    if (nextHp === 0) {
      if (standingAllies.length > 0) {
        knocked = true;
      } else {
        killed = true;
      }
    }

    nextPlayers[closestEnemy.id] = {
      ...closestEnemy,
      hp: nextHp,
      knocked,
      bleedOutTimer: knocked ? 60 : 0,
      alive: !killed,
      deaths: killed ? closestEnemy.deaths + 1 : closestEnemy.deaths,
      lastUpdated: now,
    };

    nextPlayers[bot.id] = {
      ...nextPlayers[bot.id],
      damageDealt: nextPlayers[bot.id].damageDealt + dealt,
      score: nextPlayers[bot.id].score + dealt + (killed ? 100 : 0),
      kills: killed ? nextPlayers[bot.id].kills + 1 : nextPlayers[bot.id].kills,
    };

    if (killed) {
      killFeedAdditions.push({
        id: `kf_${now}_${bot.id}`,
        killerName: bot.name,
        victimName: closestEnemy.name,
        weaponName: getWeaponDisplayLabel(bot.weapon),
        headshot: hitZone === 'head',
        timestamp: now,
      });
    }

    if (!closestEnemy.isBot) {
      playerDamaged = true;
    }

    combatEvents.push({
      id: `bot_evt_${now}_${bot.id}`,
      shooterId: bot.id,
      shooterName: bot.name,
      targetId: closestEnemy.id,
      targetName: closestEnemy.name,
      blocked: false,
      reason: hitZone === 'head' ? 'HEADSHOT' : 'ENEMY HIT',
      damage: dealt,
      weapon: bot.weapon,
      hitZone,
      headshot: hitZone === 'head',
      knocked,
      killed,
      mode: 'map',
      shooterLat: moved.lat,
      shooterLng: moved.lng,
      impactLat: closestEnemy.lat,
      impactLng: closestEnemy.lng,
      timestamp: now,
    });
  }

  return {
    nextPlayers,
    nextLoot,
    combatEvents,
    playerDamaged,
    killFeedAdditions,
  };
}
