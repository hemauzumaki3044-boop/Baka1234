import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CombatEvent,
  GameMode,
  HitZone,
  LootItem,
  MatchPhase,
  PlayerState,
  RoomState,
  TeamColor,
  WeaponId,
} from '../types/game';
import { soundEngine } from '../utils/soundEngine';
import {
  computeWeaponDamage,
  evaluateGpsShot,
  getWeaponDisplayLabel,
} from '../modules/weapons';
import { createInitialSafeZone, getZoneDamagePerSecond, stepSafeZone } from '../modules/zone';
import { generateInitialLoot, spawnAirdropItem } from '../modules/loot';
import { stepBotsAI } from '../modules/bots';

const DEFAULT_LAT = 37.7749;
const DEFAULT_LNG = -122.4194;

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
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([x, y]) => [
    lat + (x * sin + y * cos) * latScale,
    lng + (x * cos - y * sin) * lngScale,
  ]);
}

function createFreshDemoPlayer(opts: {
  id: string;
  name: string;
  team: TeamColor;
  lat: number;
  lng: number;
  heading: number;
  isHost: boolean;
  isBot?: boolean;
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
    accuracy: 6,
    heading: opts.heading,
    isHost: opts.isHost,
    isBot: opts.isBot,
    lastUpdated: Date.now(),
  };
}

function createDemoRoom(
  name: string,
  team: TeamColor,
  lat: number,
  lng: number
): { playerId: string; room: RoomState } {
  const playerId = 'local_player';
  const enemyTeam: TeamColor = team === 'red' ? 'blue' : 'red';
  const code = String(Math.floor(1000 + Math.random() * 9000));

  const players: Record<string, PlayerState> = {
    [playerId]: createFreshDemoPlayer({
      id: playerId,
      name,
      team,
      lat,
      lng,
      heading: 0,
      isHost: true,
    }),
    bot_alpha: createFreshDemoPlayer({
      id: 'bot_alpha',
      name: 'Arun-Bot',
      team: enemyTeam,
      lat: lat + 0.00042,
      lng: lng + 0.00036,
      heading: 210,
      isHost: false,
      isBot: true,
    }),
    bot_bravo: createFreshDemoPlayer({
      id: 'bot_bravo',
      name: 'Ravi-Bot',
      team: enemyTeam,
      lat: lat - 0.00036,
      lng: lng + 0.00045,
      heading: 310,
      isHost: false,
      isBot: true,
    }),
    bot_charlie: createFreshDemoPlayer({
      id: 'bot_charlie',
      name: 'Kiran-Bot',
      team: enemyTeam,
      lat: lat + 0.00052,
      lng: lng - 0.00034,
      heading: 135,
      isHost: false,
      isBot: true,
    }),
    bot_ally: createFreshDemoPlayer({
      id: 'bot_ally',
      name: 'Wingman-01',
      team,
      lat: lat + 0.00018,
      lng: lng - 0.00024,
      heading: 45,
      isHost: false,
      isBot: true,
    }),
  };

  const wallLat = lat + 0.00021;
  const wallLng = lng + 0.00018;

  return {
    playerId,
    room: {
      code,
      hostId: playerId,
      players,
      walls: [
        {
          id: 'wall_demo_1',
          lat: wallLat,
          lng: wallLng,
          widthMeters: 28,
          heightMeters: 9,
          angleDeg: -35,
          corners: buildWallCorners(wallLat, wallLng, 28, 9, -35),
          createdBy: playerId,
        },
      ],
      loot: generateInitialLoot(lat, lng, 14),
      killFeed: [],
      safeZone: createInitialSafeZone(lat, lng),
      matchPhase: 'countdown',
      countdownSec: 10,
      matchStartTime: null,
      winnerTeam: null,
      winnerName: null,
      nextAirdropTimer: 120,
      createdAt: Date.now(),
    },
  };
}

export function useRoomSync() {
  const [room, setRoom] = useState<RoomState | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastCombatEvent, setLastCombatEvent] = useState<CombatEvent | null>(null);
  const [firebaseRtdbUrl, setFirebaseRtdbUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('lightwar_firebase_rtdb_url') || '';
    } catch {
      return '';
    }
  });

  const wsRef = useRef<WebSocket | null>(null);
  const roomRef = useRef<RoomState | null>(null);
  const playerIdRef = useRef<string | null>(null);
  const isDemoRef = useRef(false);
  const botShotTimesRef = useRef<Record<string, number>>({});

  roomRef.current = room;
  playerIdRef.current = playerId;
  isDemoRef.current = isDemoMode;

  const saveFirebaseUrl = useCallback((url: string) => {
    const cleaned = url.trim().replace(/\/+$/, '');
    setFirebaseRtdbUrl(cleaned);
    try {
      if (cleaned) {
        localStorage.setItem('lightwar_firebase_rtdb_url', cleaned);
      } else {
        localStorage.removeItem('lightwar_firebase_rtdb_url');
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const syncFirebaseRoom = useCallback(
    async (nextRoom: RoomState) => {
      if (!firebaseRtdbUrl) return;
      try {
        await fetch(`${firebaseRtdbUrl}/rooms/${nextRoom.code}.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(nextRoom),
        });
      } catch {
        // Ignore network/offline errors
      }
    },
    [firebaseRtdbUrl]
  );

  const closeSocket = useCallback(() => {
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // Ignore
      }
      wsRef.current = null;
    }
    setConnected(false);
  }, []);

  const connectAndSend = useCallback(
    (payload: Record<string, unknown>) => {
      closeSocket();
      setError(null);
      setIsDemoMode(false);

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;

      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        const timeout = window.setTimeout(() => {
          if (ws.readyState !== WebSocket.OPEN) {
            ws.close();
            setError('Multiplayer server unreachable. Try Solo Skirmish (Bots) instead.');
          }
        }, 4000);

        ws.onopen = () => {
          window.clearTimeout(timeout);
          setConnected(true);
          ws.send(JSON.stringify(payload));
        };

        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(String(evt.data));
            if (msg.type === 'room:joined') {
              setPlayerId(msg.playerId);
              setRoom(msg.room);
              setError(null);
              syncFirebaseRoom(msg.room);
            } else if (msg.type === 'room:state') {
              setRoom(msg.room);
            } else if (msg.type === 'room:error') {
              setError(msg.message || 'Unable to join room');
              closeSocket();
            } else if (msg.type === 'combat:event') {
              const combatEvt = msg.event as CombatEvent;
              setLastCombatEvent(combatEvt);
              if (combatEvt.shooterId === playerIdRef.current) {
                if (combatEvt.blocked) {
                  soundEngine.playBlockedWall();
                } else if (combatEvt.damage > 0 && combatEvt.targetId) {
                  soundEngine.playHit(Boolean(combatEvt.headshot));
                }
              }
              if (
                combatEvt.targetId &&
                combatEvt.targetId === playerIdRef.current &&
                !combatEvt.blocked &&
                combatEvt.damage > 0
              ) {
                soundEngine.playDamageTaken();
              }
            }
          } catch {
            // Ignore malformed packets
          }
        };

        ws.onclose = () => {
          window.clearTimeout(timeout);
          setConnected(false);
        };

        ws.onerror = () => {
          window.clearTimeout(timeout);
          setConnected(false);
        };
      } catch {
        setError('WebSocket unavailable in offline mode.');
      }
    },
    [closeSocket, syncFirebaseRoom]
  );

  const createRoom = useCallback(
    (name: string, team: TeamColor, lat?: number, lng?: number) => {
      connectAndSend({
        type: 'room:create',
        name,
        team,
        lat: lat ?? DEFAULT_LAT,
        lng: lng ?? DEFAULT_LNG,
      });
    },
    [connectAndSend]
  );

  const joinRoom = useCallback(
    (code: string, name: string, team: TeamColor, lat?: number, lng?: number) => {
      connectAndSend({
        type: 'room:join',
        code: code.trim(),
        name,
        team,
        lat,
        lng,
      });
    },
    [connectAndSend]
  );

  const startDemoSkirmish = useCallback(
    (name: string, team: TeamColor, lat?: number, lng?: number) => {
      closeSocket();
      setError(null);
      setIsDemoMode(true);
      setConnected(true);
      botShotTimesRef.current = {};
      const demo = createDemoRoom(
        name,
        team,
        lat ?? DEFAULT_LAT,
        lng ?? DEFAULT_LNG
      );
      setPlayerId(demo.playerId);
      setRoom(demo.room);
      syncFirebaseRoom(demo.room);
    },
    [closeSocket, syncFirebaseRoom]
  );

  const leaveRoom = useCallback(() => {
    closeSocket();
    setRoom(null);
    setPlayerId(null);
    setIsDemoMode(false);
    setLastCombatEvent(null);
  }, [closeSocket]);

  const startMatchNow = useCallback(() => {
    if (isDemoRef.current) {
      setRoom((prev) =>
        prev && prev.matchPhase === 'countdown'
          ? {
              ...prev,
              matchPhase: 'playing',
              countdownSec: 0,
              matchStartTime: Date.now(),
            }
          : prev
      );
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'match:start_now' }));
    }
  }, []);

  const resetMatch = useCallback(() => {
    if (isDemoRef.current) {
      botShotTimesRef.current = {};
      setRoom((prev) => {
        if (!prev) return prev;
        const me = playerIdRef.current ? prev.players[playerIdRef.current] : null;
        const fresh = createDemoRoom(
          me?.name || 'Striker',
          me?.team || 'red',
          prev.safeZone.centerLat,
          prev.safeZone.centerLng
        );
        return fresh.room;
      });
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'room:reset' }));
    }
  }, []);

  // Solo Demo simulation tick (countdown -> zone phases -> airdrops -> bot AI -> bleed-out -> win/loss)
  useEffect(() => {
    if (!isDemoMode) return;

    const interval = window.setInterval(() => {
      const pendingEvents: CombatEvent[] = [];
      let damagedMe = false;
      let justWarnedZone = false;

      setRoom((prev) => {
        if (!prev) return prev;

        if (prev.matchPhase === 'countdown') {
          const nextCountdown = Math.max(0, prev.countdownSec - 1);
          if (nextCountdown <= 0) {
            return {
              ...prev,
              matchPhase: 'playing',
              countdownSec: 0,
              matchStartTime: Date.now(),
            };
          }
          soundEngine.playPing();
          return { ...prev, countdownSec: nextCountdown };
        }

        if (prev.matchPhase !== 'playing') return prev;

        const now = Date.now();
        const botStep = stepBotsAI(prev, botShotTimesRef.current, now);
        const nextPlayers = botStep.nextPlayers;
        const nextLoot = botStep.nextLoot;
        if (botStep.combatEvents.length > 0) {
          pendingEvents.push(...botStep.combatEvents);
        }
        if (botStep.playerDamaged) damagedMe = true;

        const { nextZone, justWarned30s } = stepSafeZone(prev.safeZone);
        if (justWarned30s) justWarnedZone = true;

        let nextAirdropTimer = prev.nextAirdropTimer - 1;
        if (nextAirdropTimer <= 0) {
          nextAirdropTimer = 120;
          nextLoot.push(
            spawnAirdropItem(
              nextZone.centerLat,
              nextZone.centerLng,
              nextZone.radiusMeters
            )
          );
        }

        // Apply zone damage & knocked bleed-out for all players
        const zoneDmg = getZoneDamagePerSecond(nextZone.phase);
        const nextKillFeed = [...botStep.killFeedAdditions, ...prev.killFeed];

        for (const [id, p] of Object.entries(nextPlayers)) {
          if (!p.alive) continue;

          if (p.knocked) {
            const nextBleed = Math.max(0, p.bleedOutTimer - 1);
            if (nextBleed <= 0) {
              nextPlayers[id] = {
                ...p,
                alive: false,
                knocked: false,
                bleedOutTimer: 0,
                deaths: p.deaths + 1,
              };
              nextKillFeed.unshift({
                id: `kf_bleed_${now}_${id}`,
                killerName: 'Bleed-out',
                victimName: p.name,
                weaponName: 'Bleedout',
                headshot: false,
                timestamp: now,
              });
            } else {
              nextPlayers[id] = { ...p, bleedOutTimer: nextBleed };
            }
            continue;
          }

          if (p.lat != null && p.lng != null) {
            const R = 6371000;
            const dLat = ((nextZone.centerLat - p.lat) * Math.PI) / 180;
            const dLng = ((nextZone.centerLng - p.lng) * Math.PI) / 180;
            const a =
              Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos((p.lat * Math.PI) / 180) *
                Math.cos((nextZone.centerLat * Math.PI) / 180) *
                Math.sin(dLng / 2) *
                Math.sin(dLng / 2);
            const dist = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

            if (dist > nextZone.radiusMeters) {
              const hpAfter = Math.max(0, p.hp - zoneDmg);
              if (hpAfter === 0) {
                const standingAllies = Object.values(nextPlayers).filter(
                  (ally) =>
                    ally.id !== id &&
                    ally.team === p.team &&
                    ally.alive &&
                    !ally.knocked
                );
                if (standingAllies.length > 0) {
                  nextPlayers[id] = {
                    ...p,
                    hp: 0,
                    knocked: true,
                    bleedOutTimer: 60,
                    crouched: true,
                  };
                } else {
                  nextPlayers[id] = {
                    ...p,
                    hp: 0,
                    alive: false,
                    deaths: p.deaths + 1,
                  };
                  nextKillFeed.unshift({
                    id: `kf_zone_${now}_${id}`,
                    killerName: 'Blue Zone',
                    victimName: p.name,
                    weaponName: 'Zone',
                    headshot: false,
                    timestamp: now,
                  });
                }
              } else {
                nextPlayers[id] = { ...p, hp: hpAfter };
              }
            }
          }
        }

        // Check team victory/defeat
        const all = Object.values(nextPlayers);
        const me = playerIdRef.current ? nextPlayers[playerIdRef.current] : null;
        const myTeam = me?.team ?? 'red';
        const myTeamAlive = all.some((p) => p.team === myTeam && p.alive);
        const enemiesAlive = all.some((p) => p.team !== myTeam && p.alive);

        let matchPhase: MatchPhase = prev.matchPhase;
        let winnerTeam: TeamColor | null = prev.winnerTeam;
        let winnerName: string | null = prev.winnerName;

        if (!myTeamAlive) {
          matchPhase = 'ended';
          winnerTeam = myTeam === 'red' ? 'blue' : 'red';
          winnerName = 'Enemy Squad';
        } else if (!enemiesAlive) {
          matchPhase = 'ended';
          winnerTeam = myTeam;
          winnerName = me?.name || 'You';
        }

        return {
          ...prev,
          players: nextPlayers,
          loot: nextLoot,
          killFeed: nextKillFeed.slice(0, 8),
          safeZone: nextZone,
          nextAirdropTimer,
          matchPhase,
          winnerTeam,
          winnerName,
        };
      });

      if (pendingEvents.length > 0) {
        setLastCombatEvent(pendingEvents[pendingEvents.length - 1]);
      }
      if (damagedMe) {
        soundEngine.playDamageTaken();
      }
      if (justWarnedZone) {
        soundEngine.playZoneWarning();
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [isDemoMode]);

  const updatePlayer = useCallback(
    (patch: {
      lat?: number;
      lng?: number;
      accuracy?: number;
      heading?: number;
      crouched?: boolean;
      weapon?: WeaponId;
      hp?: number;
      medkits?: number;
      armorLevel?: 0 | 1 | 2 | 3;
      helmetLevel?: 0 | 1 | 2 | 3;
    }) => {
      if (isDemoRef.current) {
        setRoom((prev) => {
          if (!prev || !playerIdRef.current) return prev;
          const cur = prev.players[playerIdRef.current];
          if (!cur) return prev;
          return {
            ...prev,
            players: {
              ...prev.players,
              [playerIdRef.current]: {
                ...cur,
                ...patch,
                lastUpdated: Date.now(),
              },
            },
          };
        });
        return;
      }

      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'player:update',
            ...patch,
          })
        );
      }
    },
    []
  );

  const pickupLoot = useCallback((item: LootItem) => {
    soundEngine.playPickup();

    if (isDemoRef.current) {
      setRoom((prev) => {
        if (!prev || !playerIdRef.current) return prev;
        const me = prev.players[playerIdRef.current];
        if (!me || !me.alive || me.knocked) return prev;
        const targetItem = prev.loot.find((l) => l.id === item.id && !l.collected);
        if (!targetItem) return prev;

        const nextLoot = prev.loot.map((l) =>
          l.id === item.id ? { ...l, collected: true } : l
        );
        const nextMe = { ...me };

        if (targetItem.type === 'medkit') nextMe.medkits += 1;
        else if (targetItem.type === 'armor')
          nextMe.armorLevel = Math.max(nextMe.armorLevel, targetItem.level ?? 1) as 0 | 1 | 2 | 3;
        else if (targetItem.type === 'helmet')
          nextMe.helmetLevel = Math.max(nextMe.helmetLevel, targetItem.level ?? 1) as 0 | 1 | 2 | 3;
        else if (targetItem.type === 'rifle') nextMe.weapon = 'rifle';
        else if (targetItem.type === 'sniper') nextMe.weapon = 'sniper';
        else if (targetItem.type === 'loot_drop') {
          nextMe.armorLevel = 3;
          nextMe.helmetLevel = 3;
          nextMe.weapon = 'sniper';
          nextMe.medkits += 1;
        }

        return {
          ...prev,
          loot: nextLoot,
          players: { ...prev.players, [me.id]: nextMe },
        };
      });
      return;
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'loot:pickup',
          lootId: item.id,
        })
      );
    }
  }, []);

  const reviveTeammate = useCallback((targetId: string) => {
    soundEngine.playHeal();
    if (isDemoRef.current) {
      setRoom((prev) => {
        if (!prev) return prev;
        const target = prev.players[targetId];
        if (!target || !target.alive || !target.knocked) return prev;
        return {
          ...prev,
          players: {
            ...prev.players,
            [targetId]: {
              ...target,
              knocked: false,
              hp: 40,
              bleedOutTimer: 0,
              reviverId: null,
            },
          },
        };
      });
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'combat:revive', targetId }));
    }
  }, []);

  const addWall = useCallback((lat: number, lng: number, angleDeg = 0) => {
    if (isDemoRef.current) {
      setRoom((prev) => {
        if (!prev || !playerIdRef.current) return prev;
        const wall = {
          id: `wall_${Date.now()}`,
          lat,
          lng,
          widthMeters: 26,
          heightMeters: 10,
          angleDeg,
          corners: buildWallCorners(lat, lng, 26, 10, angleDeg),
          createdBy: playerIdRef.current,
        };
        return { ...prev, walls: [...prev.walls, wall] };
      });
      return;
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'wall:add',
          lat,
          lng,
          widthMeters: 26,
          heightMeters: 10,
          angleDeg,
        })
      );
    }
  }, []);

  const clearWalls = useCallback(() => {
    if (isDemoRef.current) {
      setRoom((prev) => (prev ? { ...prev, walls: [] } : prev));
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'wall:clear' }));
    }
  }, []);

  const fireShot = useCallback(
    (opts: {
      mode: GameMode;
      weapon: WeaponId;
      headingDeg?: number;
      lat?: number | null;
      lng?: number | null;
      scoped?: boolean;
      aimAssist?: boolean;
      time?: number;
      targetId?: string | null;
      hitZone?: HitZone;
      clientBlocked?: boolean;
      reason?: string;
      damage?: number;
      impactLat?: number | null;
      impactLng?: number | null;
    }) => {
      const curRoom = roomRef.current;
      const curId = playerIdRef.current;
      if (!curRoom || !curId) return;
      const shooter = curRoom.players[curId];
      if (!shooter || !shooter.alive || shooter.knocked || curRoom.matchPhase !== 'playing') {
        return;
      }

      const now = Date.now();
      const shotTime = opts.time ?? now;
      const shotLat = opts.lat ?? shooter.lat;
      const shotLng = opts.lng ?? shooter.lng;
      const shotHeading = opts.headingDeg ?? shooter.heading ?? 0;

      if (isDemoRef.current) {
        let target: PlayerState | null = null;
        let hitZone: HitZone = opts.hitZone ?? 'body';
        let blocked = Boolean(opts.clientBlocked);
        let reason = opts.reason || 'MISSED';
        let dmg = 0;
        let impactLat = opts.impactLat ?? null;
        let impactLng = opts.impactLng ?? null;

        if (opts.mode !== 'round' && shotLat != null && shotLng != null) {
          const evalRes = evaluateGpsShot({
            shooter,
            shooterLat: shotLat,
            shooterLng: shotLng,
            headingDeg: shotHeading,
            weapon: opts.weapon,
            scoped: opts.scoped,
            aimAssist: opts.aimAssist,
            candidates: Object.values(curRoom.players),
            walls: curRoom.walls,
          });
          target = evalRes.target;
          hitZone = evalRes.hitZone;
          blocked = evalRes.blocked;
          reason = evalRes.reason;
          dmg = evalRes.damage;
          impactLat = evalRes.impactLat;
          impactLng = evalRes.impactLng;
        } else if (opts.targetId) {
          target = curRoom.players[opts.targetId] ?? null;
          if (target && target.team !== shooter.team && target.alive) {
            if (target.crouched && !blocked) {
              blocked = true;
              reason = 'NO DAMAGE - COVER!';
            }
            if (!blocked) {
              dmg =
                opts.damage ??
                computeWeaponDamage({
                  weapon: opts.weapon,
                  hitZone,
                  armorLevel: target.armorLevel,
                  helmetLevel: target.helmetLevel,
                });
              reason = hitZone === 'head' ? 'HEADSHOT' : 'ENEMY HIT';
            }
          }
        }

        if (opts.mode !== 'round') {
          if (blocked) {
            soundEngine.playBlockedWall();
          } else if (dmg > 0 && target) {
            soundEngine.playHit(hitZone === 'head');
          }
        }

        let knocked = false;
        let killed = false;

        if (dmg > 0 && target) {
          const nextHpPreview = Math.max(0, target.hp - dmg);
          if (nextHpPreview === 0) {
            if (target.knocked) {
              killed = true;
            } else {
              const allies = Object.values(curRoom.players).filter(
                (a) => a.id !== target!.id && a.team === target!.team && a.alive && !a.knocked
              );
              if (allies.length > 0) knocked = true;
              else killed = true;
            }
          }
        }

        setRoom((prev) => {
          if (!prev) return prev;
          const nextPlayers = { ...prev.players };
          const s = nextPlayers[curId];
          if (!s) return prev;

          let nextKillFeed = prev.killFeed;
          let matchPhase = prev.matchPhase;
          let winnerTeam = prev.winnerTeam;
          let winnerName = prev.winnerName;

          nextPlayers[curId] = {
            ...s,
            lastShotAt: now,
            heading: shotHeading,
            lastUpdated: now,
          };

          if (dmg > 0 && target && nextPlayers[target.id]) {
            const t = nextPlayers[target.id];
            const nextHp = Math.max(0, t.hp - dmg);
            let nextKnocked = t.knocked;
            let nextAlive = t.alive;
            let nextBleed = t.bleedOutTimer;

            if (nextHp === 0) {
              if (t.knocked) {
                nextKnocked = false;
                nextAlive = false;
              } else {
                const allies = Object.values(nextPlayers).filter(
                  (a) => a.id !== t.id && a.team === t.team && a.alive && !a.knocked
                );
                if (allies.length > 0) {
                  nextKnocked = true;
                  nextBleed = 60;
                } else {
                  nextAlive = false;
                }
              }
            }

            const targetDied = t.alive && !nextAlive;
            nextPlayers[target.id] = {
              ...t,
              hp: nextHp,
              knocked: nextKnocked,
              bleedOutTimer: nextBleed,
              alive: nextAlive,
              deaths: targetDied ? t.deaths + 1 : t.deaths,
              lastUpdated: now,
            };
            nextPlayers[curId] = {
              ...nextPlayers[curId],
              damageDealt: s.damageDealt + dmg,
              score: s.score + dmg + (targetDied ? 100 : 0),
              kills: targetDied ? s.kills + 1 : s.kills,
            };

            if (targetDied) {
              nextKillFeed = [
                {
                  id: `kf_${now}_${Math.random()}`,
                  killerName: s.name,
                  victimName: t.name,
                  weaponName: getWeaponDisplayLabel(opts.weapon),
                  headshot: hitZone === 'head',
                  timestamp: now,
                },
                ...prev.killFeed,
              ].slice(0, 8);
            }

            const enemiesLeft = Object.values(nextPlayers).some(
              (p) => p.team !== s.team && p.alive
            );
            if (!enemiesLeft) {
              matchPhase = 'ended';
              winnerTeam = s.team;
              winnerName = s.name;
            }
          }

          return {
            ...prev,
            players: nextPlayers,
            killFeed: nextKillFeed,
            matchPhase,
            winnerTeam,
            winnerName,
          };
        });

        setLastCombatEvent({
          id: `evt_${now}_${Math.random()}`,
          shooterId: shooter.id,
          shooterName: shooter.name,
          targetId: target ? target.id : null,
          targetName: target ? target.name : null,
          blocked,
          reason,
          damage: dmg,
          weapon: opts.weapon,
          hitZone,
          headshot: !blocked && dmg > 0 && hitZone === 'head',
          knocked,
          killed,
          mode: opts.mode,
          shooterLat: shotLat,
          shooterLng: shotLng,
          shooterHeading: shotHeading,
          impactLat,
          impactLng,
          timestamp: now,
        });
        return;
      }

      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'combat:fire',
            shooterId: curId,
            lat: shotLat,
            lng: shotLng,
            heading: shotHeading,
            weapon: opts.weapon,
            scoped: opts.scoped,
            aimAssist: opts.aimAssist,
            time: shotTime,
            mode: opts.mode,
            targetId: opts.targetId ?? null,
            hitZone: opts.hitZone ?? 'body',
            clientBlocked: opts.clientBlocked ?? false,
            reason: opts.reason ?? '',
            damage: opts.damage ?? 0,
          })
        );
      }
    },
    []
  );

  const awardLocalPoints = useCallback((points: number, isKill = false, dmg = 0) => {
    if (!isDemoRef.current) return;
    setRoom((prev) => {
      if (!prev || !playerIdRef.current) return prev;
      const me = prev.players[playerIdRef.current];
      if (!me) return prev;
      return {
        ...prev,
        players: {
          ...prev.players,
          [playerIdRef.current]: {
            ...me,
            score: me.score + points,
            damageDealt: me.damageDealt + dmg,
            kills: isKill ? me.kills + 1 : me.kills,
          },
        },
      };
    });
  }, []);

  const respawnSelf = useCallback(() => {
    if (isDemoRef.current) {
      setRoom((prev) => {
        if (!prev || !playerIdRef.current) return prev;
        const me = prev.players[playerIdRef.current];
        if (!me) return prev;
        return {
          ...prev,
          players: {
            ...prev.players,
            [playerIdRef.current]: {
              ...me,
              hp: 100,
              alive: true,
              knocked: false,
              bleedOutTimer: 0,
              crouched: false,
            },
          },
        };
      });
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'player:respawn' }));
    }
  }, []);

  useEffect(() => {
    return () => closeSocket();
  }, [closeSocket]);

  const currentPlayer =
    room && playerId ? room.players[playerId] ?? null : null;

  return {
    room,
    playerId,
    currentPlayer,
    isDemoMode,
    connected,
    error,
    lastCombatEvent,
    firebaseRtdbUrl,
    saveFirebaseUrl,
    createRoom,
    joinRoom,
    startDemoSkirmish,
    leaveRoom,
    startMatchNow,
    resetMatch,
    updatePlayer,
    pickupLoot,
    reviveTeammate,
    addWall,
    clearWalls,
    fireShot,
    awardLocalPoints,
    respawnSelf,
  };
}
