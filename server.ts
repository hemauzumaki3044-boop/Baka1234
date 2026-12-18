import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  CombatEvent,
  GameMode,
  HitZone,
  KillFeedEntry,
  PlayerState,
  RoomState,
  TeamColor,
  WallObstacle,
  WeaponId,
} from './src/types/game.ts';
import {
  computeWeaponDamage,
  evaluateGpsShot,
  getWeaponDisplayLabel,
} from './src/modules/weapons.ts';
import { createInitialSafeZone, getZoneDamagePerSecond, stepSafeZone } from './src/modules/zone.ts';
import { generateInitialLoot, spawnAirdropItem } from './src/modules/loot.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

interface ClientSocket extends WebSocket {
  clientId?: string;
  roomCode?: string;
  isAlive?: boolean;
}

const rooms = new Map<string, RoomState>();
const roomSockets = new Map<string, Set<ClientSocket>>();

const DEFAULT_LAT = 37.7749;
const DEFAULT_LNG = -122.4194;

function generateRoomCode(): string {
  for (let i = 0; i < 50; i++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

function generateId(prefix = 'p'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function createFreshPlayer(opts: {
  id: string;
  name: string;
  team: TeamColor;
  lat: number | null;
  lng: number | null;
  isHost: boolean;
}): PlayerState {
  return {
    id: opts.id,
    name: opts.name,
    team: opts.team,
    hp: 100,
    score: 0,
    kills: 0,
    deaths: 0,
    damageDealt: 0,
    alive: true,
    knocked: false,
    bleedOutTimer: 0,
    reviverId: null,
    crouched: false,
    armorLevel: 0,
    helmetLevel: 0,
    medkits: 1,
    weapon: 'rifle',
    lat: opts.lat,
    lng: opts.lng,
    accuracy: 8,
    heading: 0,
    isHost: opts.isHost,
    lastUpdated: Date.now(),
  };
}

function buildWallCorners(
  lat: number,
  lng: number,
  widthMeters: number,
  heightMeters: number,
  angleDeg: number
): [number, number][] {
  const latScale = 1 / 111320;
  const lngScale = 1 / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const hw = widthMeters / 2;
  const hh = heightMeters / 2;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const localCorners: [number, number][] = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];

  return localCorners.map(([x, y]) => {
    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;
    return [lat + ry * latScale, lng + rx * lngScale];
  });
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

function segmentsIntersect(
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

function segmentIntersectionPoint(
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

function findWallHitBetween(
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

function distanceMeters(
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

function pushKillFeed(room: RoomState, entry: KillFeedEntry) {
  room.killFeed = [entry, ...room.killFeed].slice(0, 8);
}

function checkMatchWinner(room: RoomState) {
  if (room.matchPhase !== 'playing') return;
  const players = Object.values(room.players);
  if (players.length < 2) return;

  const redPlayers = players.filter((p) => p.team === 'red');
  const bluePlayers = players.filter((p) => p.team === 'blue');
  if (redPlayers.length === 0 || bluePlayers.length === 0) return;

  const redAlive = redPlayers.some((p) => p.alive);
  const blueAlive = bluePlayers.some((p) => p.alive);

  if (!redAlive && blueAlive) {
    room.matchPhase = 'ended';
    room.winnerTeam = 'blue';
    room.winnerName = 'Blue Squad';
  } else if (!blueAlive && redAlive) {
    room.matchPhase = 'ended';
    room.winnerTeam = 'red';
    room.winnerName = 'Red Squad';
  }
}

function broadcastRoom(code: string, payload: unknown) {
  const sockets = roomSockets.get(code);
  if (!sockets) return;
  const msg = JSON.stringify(payload);
  for (const sock of sockets) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(msg);
    }
  }
}

function removeClientFromRoom(ws: ClientSocket) {
  const code = ws.roomCode;
  const clientId = ws.clientId;
  if (!code || !clientId) return;

  const sockets = roomSockets.get(code);
  if (sockets) {
    sockets.delete(ws);
    if (sockets.size === 0) {
      roomSockets.delete(code);
    }
  }

  const room = rooms.get(code);
  if (!room) return;

  delete room.players[clientId];
  const remainingIds = Object.keys(room.players).filter((id) => !room.players[id].isBot);

  if (remainingIds.length === 0) {
    rooms.delete(code);
    return;
  }

  if (room.hostId === clientId) {
    const nextHostId = remainingIds[0];
    room.hostId = nextHostId;
    room.players[nextHostId].isHost = true;
  }

  broadcastRoom(code, { type: 'room:state', room });
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = String(req.params.code || '').trim();
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ exists: false });
      return;
    }
    res.json({
      exists: true,
      code: room.code,
      playerCount: Object.keys(room.players).length,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const pathname = (request.url || '').split('?')[0];
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (ws: ClientSocket) => {
    ws.clientId = generateId('p');
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(raw));
      } catch {
        return;
      }

      const type = String(data.type || '');

      if (type === 'room:create') {
        if (ws.roomCode) removeClientFromRoom(ws);
        const code = generateRoomCode();
        const name = String(data.name || 'Operative').slice(0, 20);
        const team: TeamColor = data.team === 'blue' ? 'blue' : 'red';
        const lat = typeof data.lat === 'number' ? data.lat : DEFAULT_LAT;
        const lng = typeof data.lng === 'number' ? data.lng : DEFAULT_LNG;

        const player = createFreshPlayer({
          id: ws.clientId!,
          name,
          team,
          lat,
          lng,
          isHost: true,
        });

        const room: RoomState = {
          code,
          hostId: ws.clientId!,
          players: { [ws.clientId!]: player },
          walls: [],
          loot: generateInitialLoot(lat, lng, 12),
          killFeed: [],
          safeZone: createInitialSafeZone(lat, lng),
          matchPhase: 'countdown',
          countdownSec: 10,
          matchStartTime: null,
          winnerTeam: null,
          winnerName: null,
          nextAirdropTimer: 120,
          createdAt: Date.now(),
        };

        rooms.set(code, room);
        roomSockets.set(code, new Set([ws]));
        ws.roomCode = code;

        ws.send(
          JSON.stringify({
            type: 'room:joined',
            playerId: ws.clientId,
            room,
          })
        );
        return;
      }

      if (type === 'room:join') {
        const code = String(data.code || '').trim();
        const room = rooms.get(code);
        if (!room) {
          ws.send(
            JSON.stringify({
              type: 'room:error',
              message: `Room ${code} not found. Check the 4-digit code or create a room.`,
            })
          );
          return;
        }

        if (ws.roomCode && ws.roomCode !== code) {
          removeClientFromRoom(ws);
        }

        const name = String(data.name || 'Operative').slice(0, 20);
        const team: TeamColor = data.team === 'blue' ? 'blue' : 'red';
        const lat =
          typeof data.lat === 'number' ? data.lat : room.safeZone.centerLat;
        const lng =
          typeof data.lng === 'number' ? data.lng : room.safeZone.centerLng;

        const player = createFreshPlayer({
          id: ws.clientId!,
          name,
          team,
          lat,
          lng,
          isHost: false,
        });

        room.players[ws.clientId!] = player;
        if (!roomSockets.has(code)) roomSockets.set(code, new Set());
        roomSockets.get(code)!.add(ws);
        ws.roomCode = code;

        ws.send(
          JSON.stringify({
            type: 'room:joined',
            playerId: ws.clientId,
            room,
          })
        );
        broadcastRoom(code, { type: 'room:state', room });
        return;
      }

      if (!ws.roomCode || !ws.clientId) return;
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      const player = room.players[ws.clientId];
      if (!player) return;

      if (type === 'player:update') {
        if (typeof data.lat === 'number') player.lat = data.lat;
        if (typeof data.lng === 'number') player.lng = data.lng;
        if (typeof data.accuracy === 'number') player.accuracy = data.accuracy;
        if (typeof data.heading === 'number') player.heading = data.heading;
        if (typeof data.crouched === 'boolean') player.crouched = data.crouched;
        if (
          data.weapon === 'pistol' ||
          data.weapon === 'rifle' ||
          data.weapon === 'sniper'
        ) {
          player.weapon = data.weapon;
        }
        if (typeof data.hp === 'number') {
          player.hp = Math.max(0, Math.min(100, Math.round(data.hp)));
        }
        if (typeof data.medkits === 'number') {
          player.medkits = Math.max(0, Math.round(data.medkits));
        }
        player.lastUpdated = Date.now();
        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'match:start_now') {
        if (room.hostId !== ws.clientId) return;
        if (room.matchPhase === 'countdown') {
          room.matchPhase = 'playing';
          room.countdownSec = 0;
          room.matchStartTime = Date.now();
          broadcastRoom(room.code, { type: 'room:state', room });
        }
        return;
      }

      if (type === 'loot:pickup') {
        if (!player.alive || player.knocked) return;
        const lootId = String(data.lootId || '');
        const item = room.loot.find((l) => l.id === lootId && !l.collected);
        if (!item) return;

        item.collected = true;
        if (item.type === 'medkit') {
          player.medkits += 1;
        } else if (item.type === 'armor') {
          player.armorLevel = Math.max(
            player.armorLevel,
            item.level ?? 1
          ) as 0 | 1 | 2 | 3;
        } else if (item.type === 'helmet') {
          player.helmetLevel = Math.max(
            player.helmetLevel,
            item.level ?? 1
          ) as 0 | 1 | 2 | 3;
        } else if (item.type === 'rifle') {
          player.weapon = 'rifle';
        } else if (item.type === 'sniper') {
          player.weapon = 'sniper';
        } else if (item.type === 'loot_drop') {
          player.weapon = 'sniper';
          player.armorLevel = 3;
          player.helmetLevel = 3;
          player.medkits += 1;
        }

        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'combat:revive') {
        const targetId = String(data.targetId || '');
        const target = room.players[targetId];
        if (
          !player.alive ||
          player.knocked ||
          !target ||
          !target.alive ||
          !target.knocked ||
          target.team !== player.team
        ) {
          return;
        }
        target.knocked = false;
        target.hp = 40;
        target.bleedOutTimer = 0;
        target.reviverId = null;
        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'wall:add') {
        if (room.hostId !== ws.clientId) return;
        const lat = Number(data.lat);
        const lng = Number(data.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const widthMeters = Math.min(80, Math.max(6, Number(data.widthMeters) || 26));
        const heightMeters = Math.min(40, Math.max(4, Number(data.heightMeters) || 10));
        const angleDeg = Number(data.angleDeg) || 0;
        const wall: WallObstacle = {
          id: generateId('wall'),
          lat,
          lng,
          widthMeters,
          heightMeters,
          angleDeg,
          corners: buildWallCorners(lat, lng, widthMeters, heightMeters, angleDeg),
          createdBy: ws.clientId,
        };
        room.walls.push(wall);
        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'wall:clear') {
        if (room.hostId !== ws.clientId) return;
        room.walls = [];
        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'player:respawn') {
        player.hp = 100;
        player.alive = true;
        player.knocked = false;
        player.bleedOutTimer = 0;
        player.crouched = false;
        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'room:reset') {
        if (room.hostId !== ws.clientId) return;
        for (const p of Object.values(room.players)) {
          p.hp = 100;
          p.alive = true;
          p.knocked = false;
          p.bleedOutTimer = 0;
          p.reviverId = null;
          p.crouched = false;
          p.armorLevel = 0;
          p.helmetLevel = 0;
          p.medkits = 1;
          p.kills = 0;
          p.deaths = 0;
          p.score = 0;
          p.damageDealt = 0;
        }
        room.safeZone = createInitialSafeZone(
          room.safeZone.centerLat,
          room.safeZone.centerLng
        );
        room.loot = generateInitialLoot(
          room.safeZone.centerLat,
          room.safeZone.centerLng,
          12
        );
        room.killFeed = [];
        room.matchPhase = 'countdown';
        room.countdownSec = 10;
        room.matchStartTime = null;
        room.winnerTeam = null;
        room.winnerName = null;
        room.nextAirdropTimer = 120;
        broadcastRoom(room.code, { type: 'room:state', room });
        return;
      }

      if (type === 'combat:fire') {
        if (!player.alive || player.knocked || room.matchPhase !== 'playing') return;
        const now = Date.now();

        // Host / Server Sanity Check (time & teleport anti-cheat)
        if (typeof data.time === 'number' && Math.abs(now - data.time) > 10000) {
          return;
        }
        const shotLat = typeof data.lat === 'number' ? data.lat : player.lat;
        const shotLng = typeof data.lng === 'number' ? data.lng : player.lng;
        if (
          player.lat != null &&
          player.lng != null &&
          shotLat != null &&
          shotLng != null &&
          distanceMeters(player.lat, player.lng, shotLat, shotLng) > 40
        ) {
          return;
        }

        const mode: GameMode =
          data.mode === 'map' || data.mode === 'round' ? data.mode : 'ar';
        const weapon: WeaponId =
          data.weapon === 'pistol' || data.weapon === 'sniper'
            ? data.weapon
            : 'rifle';
        const headingDeg =
          typeof data.heading === 'number'
            ? data.heading
            : player.heading ?? 0;

        player.lastShotAt = now;
        player.heading = headingDeg;
        if (shotLat != null) player.lat = shotLat;
        if (shotLng != null) player.lng = shotLng;

        let target: PlayerState | null = null;
        let hitZone: HitZone = 'body';
        let blocked = false;
        let reason = 'MISSED';
        let dealt = 0;
        let impactLat: number | null = null;
        let impactLng: number | null = null;

        if (mode !== 'round' && shotLat != null && shotLng != null) {
          const evalRes = evaluateGpsShot({
            shooter: player,
            shooterLat: shotLat,
            shooterLng: shotLng,
            headingDeg,
            weapon,
            scoped: Boolean(data.scoped),
            aimAssist: Boolean(data.aimAssist),
            candidates: Object.values(room.players),
            walls: room.walls,
          });
          target = evalRes.target;
          hitZone = evalRes.hitZone;
          blocked = evalRes.blocked;
          reason = evalRes.reason;
          dealt = evalRes.damage;
          impactLat = evalRes.impactLat;
          impactLng = evalRes.impactLng;
        } else {
          // Round Mark Mode (indoor, no GPS)
          hitZone =
            data.hitZone === 'head' || data.hitZone === 'legs'
              ? data.hitZone
              : 'body';
          const targetId =
            typeof data.targetId === 'string' ? data.targetId : null;
          const candidate = targetId ? room.players[targetId] : null;
          if (candidate && candidate.team !== player.team && candidate.alive) {
            target = candidate;
            blocked = Boolean(data.clientBlocked) || candidate.crouched;
            reason = blocked
              ? String(data.reason || 'NO DAMAGE - COVER!')
              : hitZone === 'head'
                ? 'HEADSHOT'
                : 'ENEMY HIT';
            if (!blocked) {
              dealt = computeWeaponDamage({
                weapon,
                hitZone,
                armorLevel: candidate.armorLevel,
                helmetLevel: candidate.helmetLevel,
              });
            }
          }
        }

        let knocked = false;
        let killed = false;

        if (!blocked && dealt > 0 && target) {
          target.hp = Math.max(0, target.hp - dealt);
          player.score += dealt;
          player.damageDealt += dealt;

          if (target.hp === 0) {
            if (target.knocked) {
              killed = true;
            } else {
              const standingTeammates = Object.values(room.players).filter(
                (p) =>
                  p.id !== target!.id &&
                  p.team === target!.team &&
                  p.alive &&
                  !p.knocked
              );
              if (standingTeammates.length > 0) {
                knocked = true;
                target.knocked = true;
                target.bleedOutTimer = 60;
                target.crouched = true;
              } else {
                killed = true;
              }
            }

            if (killed) {
              target.alive = false;
              target.knocked = false;
              target.deaths += 1;
              player.kills += 1;
              player.score += 100;
              pushKillFeed(room, {
                id: generateId('kf'),
                killerName: player.name,
                victimName: target.name,
                weaponName: getWeaponDisplayLabel(weapon),
                headshot: hitZone === 'head',
                timestamp: now,
              });
              checkMatchWinner(room);
            }
          }
        }

        broadcastRoom(room.code, { type: 'room:state', room });

        const event: CombatEvent = {
          id: generateId('evt'),
          shooterId: player.id,
          shooterName: player.name,
          targetId: target ? target.id : null,
          targetName: target ? target.name : null,
          blocked,
          reason,
          damage: dealt,
          weapon,
          hitZone,
          headshot: !blocked && dealt > 0 && hitZone === 'head',
          knocked,
          killed,
          mode,
          shooterLat: shotLat,
          shooterLng: shotLng,
          shooterHeading: headingDeg,
          impactLat,
          impactLng,
          timestamp: now,
        };

        broadcastRoom(room.code, { type: 'combat:event', event });
      }
    });

    ws.on('close', () => {
      removeClientFromRoom(ws);
    });
  });

  // Keepalive, Countdown, Safe Zone, Airdrops, & Knock Bleed-out Server Tick
  setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as ClientSocket;
      if (sock.isAlive === false) {
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }

    for (const [code, room] of rooms.entries()) {
      const playerList = Object.values(room.players);
      if (playerList.length === 0) {
        rooms.delete(code);
        continue;
      }

      if (room.matchPhase === 'countdown') {
        room.countdownSec = Math.max(0, room.countdownSec - 1);
        if (room.countdownSec <= 0) {
          room.matchPhase = 'playing';
          room.matchStartTime = Date.now();
        }
        broadcastRoom(code, { type: 'room:state', room });
        continue;
      }

      if (room.matchPhase === 'playing') {
        const { nextZone } = stepSafeZone(room.safeZone);
        room.safeZone = nextZone;

        // 2-minute Airdrop Spawn
        room.nextAirdropTimer -= 1;
        if (room.nextAirdropTimer <= 0) {
          room.nextAirdropTimer = 120;
          room.loot.push(
            spawnAirdropItem(
              room.safeZone.centerLat,
              room.safeZone.centerLng,
              room.safeZone.radiusMeters
            )
          );
        }

        // Zone damage per second & Knocked bleed-out timer
        const zoneDmg = getZoneDamagePerSecond(room.safeZone.phase);
        for (const p of playerList) {
          if (!p.alive) continue;

          if (p.knocked) {
            p.bleedOutTimer = Math.max(0, p.bleedOutTimer - 1);
            if (p.bleedOutTimer <= 0) {
              p.alive = false;
              p.knocked = false;
              p.deaths += 1;
              pushKillFeed(room, {
                id: generateId('kf'),
                killerName: 'Bleed-out',
                victimName: p.name,
                weaponName: 'Zone',
                headshot: false,
                timestamp: Date.now(),
              });
              checkMatchWinner(room);
            }
            continue;
          }

          if (p.lat != null && p.lng != null) {
            const d = distanceMeters(
              p.lat,
              p.lng,
              room.safeZone.centerLat,
              room.safeZone.centerLng
            );
            if (d > room.safeZone.radiusMeters) {
              p.hp = Math.max(0, p.hp - zoneDmg);
              if (p.hp === 0) {
                const allies = playerList.filter(
                  (a) => a.id !== p.id && a.team === p.team && a.alive && !a.knocked
                );
                if (allies.length > 0) {
                  p.knocked = true;
                  p.bleedOutTimer = 60;
                  p.crouched = true;
                } else {
                  p.alive = false;
                  p.deaths += 1;
                  pushKillFeed(room, {
                    id: generateId('kf'),
                    killerName: 'Blue Zone',
                    victimName: p.name,
                    weaponName: 'Zone',
                    headshot: false,
                    timestamp: Date.now(),
                  });
                  checkMatchWinner(room);
                }
              }
            }
          }
        }
      }

      broadcastRoom(code, { type: 'room:state', room });
    }
  }, 1000);

  const distDir = path.join(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true' ? { server } : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Light War AR server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
