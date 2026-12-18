import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from '../firebase';
import type {
  CombatEvent,
  GameMode,
  HitZone,
  KillFeedEntry,
  LootItem,
  MatchPhase,
  PlayerState,
  RoomState,
  SafeZoneState,
  TeamColor,
  WallObstacle,
  WeaponId,
} from '../types/game';
import { distanceMeters, shortestAngleDiff } from '../utils/geometry';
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

function clampLat(v: number | null | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_LAT;
  return Math.max(-90, Math.min(90, v));
}

function clampLng(v: number | null | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_LNG;
  return Math.max(-180, Math.min(180, v));
}

function normHeading(v: number | null | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return ((Math.round(v) % 360) + 360) % 360;
}

function clampAccuracy(v: number | null | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 10;
  return Math.max(0, Math.min(500, v));
}

function tsToMillis(ts: unknown): number {
  if (typeof ts === 'number') return ts;
  if (ts && typeof (ts as Timestamp).toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  return Date.now();
}

function sanitizeRoomCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function sanitizeSafeZone(sz: SafeZoneState): SafeZoneState {
  return {
    centerLat: clampLat(sz.centerLat),
    centerLng: clampLng(sz.centerLng),
    radiusMeters: Math.max(0, Math.min(10000, Number(sz.radiusMeters) || 0)),
    nextCenterLat: clampLat(sz.nextCenterLat),
    nextCenterLng: clampLng(sz.nextCenterLng),
    nextRadiusMeters: Math.max(0, Math.min(10000, Number(sz.nextRadiusMeters) || 0)),
    shrinkTimer: Math.max(0, Math.min(600, Math.round(sz.shrinkTimer))),
    phase: Math.max(1, Math.min(10, Math.round(sz.phase))),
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
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([x, y]) => {
    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;
    return [lat + ry * latScale, lng + rx * lngScale];
  });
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
  const code = sanitizeRoomCode();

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

interface FirestoreRoomMeta {
  code: string;
  hostId: string;
  matchPhase: MatchPhase;
  countdownSec: number;
  matchStartTime: number | null;
  winnerTeam: TeamColor | null;
  winnerName: string | null;
  nextAirdropTimer: number;
  safeZone: SafeZoneState;
  createdAt: number;
}

export function useRoomSync() {
  const [authUser, setAuthUser] = useState<User | null>(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);

  // Multiplayer Firestore state
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [roomMeta, setRoomMeta] = useState<FirestoreRoomMeta | null>(null);
  const [fsPlayers, setFsPlayers] = useState<Record<string, PlayerState>>({});
  const [fsLoot, setFsLoot] = useState<LootItem[]>([]);
  const [fsWalls, setFsWalls] = useState<WallObstacle[]>([]);
  const [fsKillFeed, setFsKillFeed] = useState<KillFeedEntry[]>([]);

  // Solo Skirmish (local) state
  const [demoRoom, setDemoRoom] = useState<RoomState | null>(null);
  const [demoPlayerId, setDemoPlayerId] = useState<string | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);

  const [busyAuth, setBusyAuth] = useState(false);
  const [busyRoom, setBusyRoom] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastCombatEvent, setLastCombatEvent] = useState<CombatEvent | null>(null);

  const botShotTimesRef = useRef<Record<string, number>>({});
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const lastZonePhaseRef = useRef<number | null>(null);
  const lastPlayerSyncRef = useRef<{
    lat: number;
    lng: number;
    heading: number;
    at: number;
  }>({ lat: 0, lng: 0, heading: 0, at: 0 });
  const hostZoneTickCountRef = useRef(0);

  // Track Firebase Auth readiness
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const ensureSignedIn = useCallback(async (): Promise<User | null> => {
    if (auth.currentUser) {
      if (!auth.currentUser.emailVerified) {
        setError('Your Google account email must be verified to join online rooms.');
        return null;
      }
      return auth.currentUser;
    }
    setBusyAuth(true);
    setError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setAuthUser(cred.user);
      if (!cred.user.emailVerified) {
        setError('Verified email required for multiplayer rooms.');
        return null;
      }
      return cred.user;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-blocked') {
        setError('Sign-in popup blocked. Tap "Sign In with Google" and allow popups.');
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Google sign-in canceled. Sign in to create or join a multiplayer room.');
      } else if (code === 'auth/unauthorized-domain') {
        setError(
          `Domain "${window.location.hostname}" is not in Firebase Auth Authorized Domains (project: carbon-dreamlet-tkx2q). Add it in Firebase Console → Authentication → Settings → Authorized domains, or play Solo Skirmish offline.`
        );
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
      }
      return null;
    } finally {
      setBusyAuth(false);
    }
  }, []);

  const signInWithGoogle = useCallback(async () => {
    await ensureSignedIn();
  }, [ensureSignedIn]);

  const signOutUser = useCallback(async () => {
    setActiveRoomCode(null);
    setRoomMeta(null);
    setFsPlayers({});
    setFsLoot([]);
    setFsWalls([]);
    setFsKillFeed([]);
    try {
      await signOut(auth);
    } catch {
      // Ignore
    }
  }, []);

  const multiplayerRoom: RoomState | null = useMemo(() => {
    if (!roomMeta) return null;
    return {
      code: roomMeta.code,
      hostId: roomMeta.hostId,
      players: fsPlayers,
      walls: fsWalls,
      loot: fsLoot,
      killFeed: fsKillFeed,
      safeZone: roomMeta.safeZone,
      matchPhase: roomMeta.matchPhase,
      countdownSec: roomMeta.countdownSec,
      matchStartTime: roomMeta.matchStartTime,
      winnerTeam: roomMeta.winnerTeam,
      winnerName: roomMeta.winnerName,
      nextAirdropTimer: roomMeta.nextAirdropTimer,
      createdAt: roomMeta.createdAt,
    };
  }, [roomMeta, fsPlayers, fsWalls, fsLoot, fsKillFeed]);

  const room = isDemoMode ? demoRoom : multiplayerRoom;
  const playerId = isDemoMode ? demoPlayerId : authUser?.uid ?? null;

  const roomRef = useRef<RoomState | null>(null);
  const playerIdRef = useRef<string | null>(null);
  const isDemoRef = useRef(false);
  const activeCodeRef = useRef<string | null>(null);

  roomRef.current = room;
  playerIdRef.current = playerId;
  isDemoRef.current = isDemoMode;
  activeCodeRef.current = activeRoomCode;

  // Subscribe to Firestore Room & Subcollections (Auth-gated & cleaned up on exit/unmount)
  useEffect(() => {
    if (!authReady || !authUser?.uid || !activeRoomCode || isDemoMode) {
      return;
    }

    const code = activeRoomCode;
    const uid = authUser.uid;
    seenEventIdsRef.current.clear();
    lastZonePhaseRef.current = null;
    let firstEventsSnap = true;

    const roomDocPath = `rooms/${code}`;
    const unsubRoom = onSnapshot(
      doc(db, 'rooms', code),
      (snap) => {
        if (!snap.exists()) {
          setError(`Room #${code} ended or was closed by host.`);
          setActiveRoomCode(null);
          setRoomMeta(null);
          return;
        }
        const d = snap.data();
        const sz = d.safeZone as SafeZoneState;
        if (
          lastZonePhaseRef.current !== null &&
          sz.shrinkTimer === 30 &&
          d.matchPhase === 'playing'
        ) {
          soundEngine.playZoneWarning();
        }
        lastZonePhaseRef.current = sz.phase;

        setRoomMeta({
          code: String(d.code),
          hostId: String(d.hostId),
          matchPhase: d.matchPhase as MatchPhase,
          countdownSec: Number(d.countdownSec ?? 0),
          matchStartTime: d.matchStartTime ? Number(d.matchStartTime) : null,
          winnerTeam: d.winnerTeam === 'red' || d.winnerTeam === 'blue' ? d.winnerTeam : null,
          winnerName: d.winnerName ? String(d.winnerName) : null,
          nextAirdropTimer: Number(d.nextAirdropTimer ?? 120),
          safeZone: sz,
          createdAt: tsToMillis(d.createdAt),
        });
      },
      (err) => handleFirestoreError(err, OperationType.GET, roomDocPath)
    );

    const playersPath = `rooms/${code}/players`;
    const unsubPlayers = onSnapshot(
      query(collection(db, 'rooms', code, 'players'), limit(32)),
      (snap) => {
        const next: Record<string, PlayerState> = {};
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          next[docSnap.id] = {
            id: String(d.id),
            name: String(d.name),
            team: d.team === 'blue' ? 'blue' : 'red',
            hp: Number(d.hp ?? 100),
            score: Number(d.score ?? 0),
            kills: Number(d.kills ?? 0),
            deaths: Number(d.deaths ?? 0),
            damageDealt: Number(d.damageDealt ?? 0),
            alive: Boolean(d.alive),
            knocked: Boolean(d.knocked),
            bleedOutTimer: Number(d.bleedOutTimer ?? 0),
            reviverId: d.reviverId ? String(d.reviverId) : null,
            crouched: Boolean(d.crouched),
            armorLevel: (Number(d.armorLevel ?? 0) as 0 | 1 | 2 | 3),
            helmetLevel: (Number(d.helmetLevel ?? 0) as 0 | 1 | 2 | 3),
            medkits: Number(d.medkits ?? 0),
            weapon: (d.weapon === 'pistol' || d.weapon === 'sniper' ? d.weapon : 'rifle'),
            lat: typeof d.lat === 'number' ? d.lat : null,
            lng: typeof d.lng === 'number' ? d.lng : null,
            accuracy: typeof d.accuracy === 'number' ? d.accuracy : 10,
            heading: typeof d.heading === 'number' ? d.heading : 0,
            lastShotAt: Number(d.lastShotAt ?? 0) || undefined,
            isHost: Boolean(d.isHost),
            lastUpdated: tsToMillis(d.updatedAt),
          };
        });
        setFsPlayers(next);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, playersPath)
    );

    const lootPath = `rooms/${code}/loot`;
    const unsubLoot = onSnapshot(
      query(collection(db, 'rooms', code, 'loot'), limit(30)),
      (snap) => {
        const items: LootItem[] = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          items.push({
            id: String(d.id),
            type: d.type,
            level: d.level ? (Number(d.level) as 1 | 2 | 3) : undefined,
            lat: Number(d.lat),
            lng: Number(d.lng),
            roundAngle: Number(d.roundAngle ?? 0),
            roundRing: Number(d.roundRing ?? 0.4),
            amount: d.amount ? Number(d.amount) : undefined,
            collected: Boolean(d.collected),
            isAirdrop: Boolean(d.isAirdrop),
            spawnedAt: Number(d.spawnedAt ?? Date.now()),
          });
        });
        setFsLoot(items);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, lootPath)
    );

    const wallsPath = `rooms/${code}/walls`;
    const unsubWalls = onSnapshot(
      query(collection(db, 'rooms', code, 'walls'), limit(25)),
      (snap) => {
        const walls: WallObstacle[] = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          const rawCorners = Array.isArray(d.corners) ? d.corners : [];
          const corners: [number, number][] = rawCorners.map(
            (c: { lat?: number; lng?: number }) => [Number(c.lat ?? 0), Number(c.lng ?? 0)]
          );
          walls.push({
            id: String(d.id),
            lat: Number(d.lat),
            lng: Number(d.lng),
            widthMeters: Number(d.widthMeters),
            heightMeters: Number(d.heightMeters),
            angleDeg: Number(d.angleDeg),
            corners,
            createdBy: String(d.createdBy),
          });
        });
        setFsWalls(walls);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, wallsPath)
    );

    const eventsPath = `rooms/${code}/events`;
    const unsubEvents = onSnapshot(
      query(collection(db, 'rooms', code, 'events'), orderBy('createdAt', 'desc'), limit(10)),
      (snap) => {
        const feed: KillFeedEntry[] = [];
        let newestEvt: CombatEvent | null = null;

        snap.docs.forEach((docSnap, idx) => {
          const d = docSnap.data();
          const ts = tsToMillis(d.createdAt);
          const evt: CombatEvent = {
            id: String(d.id),
            shooterId: String(d.shooterId),
            shooterName: String(d.shooterName),
            targetId: d.targetId ? String(d.targetId) : null,
            targetName: d.targetName ? String(d.targetName) : null,
            blocked: Boolean(d.blocked),
            reason: String(d.reason || ''),
            damage: Number(d.damage ?? 0),
            weapon: d.weapon,
            hitZone: d.hitZone,
            headshot: Boolean(d.headshot),
            knocked: Boolean(d.knocked),
            killed: Boolean(d.killed),
            mode: d.mode,
            shooterLat: Number(d.shooterLat),
            shooterLng: Number(d.shooterLng),
            shooterHeading: Number(d.shooterHeading),
            impactLat: Number(d.impactLat),
            impactLng: Number(d.impactLng),
            timestamp: ts,
          };

          if (evt.killed && evt.targetName) {
            feed.push({
              id: `kf_${evt.id}`,
              killerName: evt.shooterName,
              victimName: evt.targetName,
              weaponName: getWeaponDisplayLabel(evt.weapon),
              headshot: Boolean(evt.headshot),
              timestamp: ts,
            });
          }

          if (idx === 0 && !seenEventIdsRef.current.has(evt.id)) {
            newestEvt = evt;
          }
          seenEventIdsRef.current.add(evt.id);
        });

        setFsKillFeed(feed.slice(0, 8));

        if (!firstEventsSnap && newestEvt) {
          const e = newestEvt as CombatEvent;
          setLastCombatEvent(e);
          if (e.shooterId === uid) {
            if (e.blocked) soundEngine.playBlockedWall();
            else if (e.damage > 0 && e.targetId) soundEngine.playHit(Boolean(e.headshot));
          }
          if (e.targetId === uid && !e.blocked && e.damage > 0) {
            soundEngine.playDamageTaken();
          }
        }
        firstEventsSnap = false;
      },
      (err) => handleFirestoreError(err, OperationType.LIST, eventsPath)
    );

    return () => {
      unsubRoom();
      unsubPlayers();
      unsubLoot();
      unsubWalls();
      unsubEvents();
    };
  }, [authReady, authUser?.uid, activeRoomCode, isDemoMode]);

  // Create Multiplayer Room in Firestore
  const createRoom = useCallback(
    async (name: string, team: TeamColor, lat?: number, lng?: number) => {
      const user = await ensureSignedIn();
      if (!user) return;

      setBusyRoom(true);
      setError(null);
      setIsDemoMode(false);
      setDemoRoom(null);
      setDemoPlayerId(null);

      try {
        let code = sanitizeRoomCode();
        for (let attempt = 0; attempt < 5; attempt++) {
          const existingSnap = await getDoc(doc(db, 'rooms', code));
          if (!existingSnap.exists()) break;
          code = sanitizeRoomCode();
        }

        const initLat = clampLat(lat);
        const initLng = clampLng(lng);
        const cleanName = (name.trim() || user.displayName || 'Host').slice(0, 20);
        const safeZone = sanitizeSafeZone(createInitialSafeZone(initLat, initLng));

        // 1. Create parent room doc first so subcollection Master Gate exists() passes
        await setDoc(doc(db, 'rooms', code), {
          code,
          hostId: user.uid,
          matchPhase: 'countdown',
          countdownSec: 10,
          matchStartTime: 0,
          winnerTeam: '',
          winnerName: '',
          nextAirdropTimer: 120,
          safeZone,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // 2. Batch-create host player doc and initial 12 loot spawns
        const batch = writeBatch(db);
        batch.set(doc(db, 'rooms', code, 'players', user.uid), {
          id: user.uid,
          ownerId: user.uid,
          name: cleanName,
          team: team === 'blue' ? 'blue' : 'red',
          hp: 100,
          score: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          alive: true,
          knocked: false,
          bleedOutTimer: 0,
          reviverId: '',
          crouched: false,
          armorLevel: 0,
          helmetLevel: 0,
          medkits: 1,
          weapon: 'rifle',
          lat: initLat,
          lng: initLng,
          accuracy: 8,
          heading: 0,
          lastShotAt: 0,
          isHost: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const initialLoot = generateInitialLoot(initLat, initLng, 12);
        for (const item of initialLoot) {
          batch.set(doc(db, 'rooms', code, 'loot', item.id), {
            id: item.id,
            type: item.type,
            level: Math.round(item.level ?? 0),
            lat: clampLat(item.lat),
            lng: clampLng(item.lng),
            roundAngle: item.roundAngle,
            roundRing: item.roundRing,
            amount: Math.round(item.amount ?? 0),
            collected: false,
            isAirdrop: Boolean(item.isAirdrop),
            spawnedAt: Math.round(item.spawnedAt),
            createdBy: user.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();

        setActiveRoomCode(code);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('{')) throw err;
        handleFirestoreError(err, OperationType.CREATE, 'rooms');
      } finally {
        setBusyRoom(false);
      }
    },
    [ensureSignedIn]
  );

  // Join Multiplayer Room in Firestore
  const joinRoom = useCallback(
    async (codeRaw: string, name: string, team: TeamColor, lat?: number, lng?: number) => {
      const user = await ensureSignedIn();
      if (!user) return;

      const code = codeRaw.trim();
      if (!/^[0-9]{4}$/.test(code)) {
        setError('Enter a valid 4-digit room code.');
        return;
      }

      setBusyRoom(true);
      setError(null);
      setIsDemoMode(false);
      setDemoRoom(null);
      setDemoPlayerId(null);

      try {
        const roomSnap = await getDoc(doc(db, 'rooms', code));
        if (!roomSnap.exists()) {
          setError(`Room #${code} not found. Check the 4-digit code or create a new room.`);
          return;
        }
        const roomData = roomSnap.data();
        const sz = roomData.safeZone as SafeZoneState;
        const initLat = clampLat(lat ?? sz.centerLat);
        const initLng = clampLng(lng ?? sz.centerLng);
        const cleanName = (name.trim() || user.displayName || 'Operative').slice(0, 20);

        await setDoc(doc(db, 'rooms', code, 'players', user.uid), {
          id: user.uid,
          ownerId: user.uid,
          name: cleanName,
          team: team === 'blue' ? 'blue' : 'red',
          hp: 100,
          score: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          alive: true,
          knocked: false,
          bleedOutTimer: 0,
          reviverId: '',
          crouched: false,
          armorLevel: 0,
          helmetLevel: 0,
          medkits: 1,
          weapon: 'rifle',
          lat: initLat,
          lng: initLng,
          accuracy: 8,
          heading: 0,
          lastShotAt: 0,
          isHost: roomData.hostId === user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        setActiveRoomCode(code);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('{')) throw err;
        handleFirestoreError(err, OperationType.WRITE, `rooms/${code}`);
      } finally {
        setBusyRoom(false);
      }
    },
    [ensureSignedIn]
  );

  // Offline / Solo Skirmish with Bots (no login required)
  const startDemoSkirmish = useCallback(
    (name: string, team: TeamColor, lat?: number, lng?: number) => {
      setActiveRoomCode(null);
      setRoomMeta(null);
      setError(null);
      setIsDemoMode(true);
      botShotTimesRef.current = {};
      const demo = createDemoRoom(
        name,
        team,
        lat ?? DEFAULT_LAT,
        lng ?? DEFAULT_LNG
      );
      setDemoPlayerId(demo.playerId);
      setDemoRoom(demo.room);
    },
    []
  );

  const leaveRoom = useCallback(async () => {
    const code = activeCodeRef.current;
    const uid = auth.currentUser?.uid;
    setActiveRoomCode(null);
    setRoomMeta(null);
    setFsPlayers({});
    setFsLoot([]);
    setFsWalls([]);
    setFsKillFeed([]);
    setIsDemoMode(false);
    setDemoRoom(null);
    setDemoPlayerId(null);
    setLastCombatEvent(null);

    if (code && uid) {
      try {
        await deleteDoc(doc(db, 'rooms', code, 'players', uid));
      } catch {
        // Ignore cleanup errors on leave
      }
    }
  }, []);

  const startMatchNow = useCallback(async () => {
    if (isDemoRef.current) {
      setDemoRoom((prev) =>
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
    const code = activeCodeRef.current;
    if (!code) return;
    try {
      await updateDoc(doc(db, 'rooms', code), {
        matchPhase: 'playing',
        countdownSec: 0,
        matchStartTime: Date.now(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `rooms/${code}`);
    }
  }, []);

  const resetMatch = useCallback(async () => {
    if (isDemoRef.current) {
      botShotTimesRef.current = {};
      setDemoRoom((prev) => {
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

    const code = activeCodeRef.current;
    const curRoom = roomRef.current;
    const uid = auth.currentUser?.uid;
    if (!code || !curRoom || !uid || curRoom.hostId !== uid) return;

    try {
      const nextZone = sanitizeSafeZone(
        createInitialSafeZone(curRoom.safeZone.centerLat, curRoom.safeZone.centerLng)
      );
      await updateDoc(doc(db, 'rooms', code), {
        matchPhase: 'countdown',
        countdownSec: 10,
        matchStartTime: 0,
        winnerTeam: '',
        winnerName: '',
        nextAirdropTimer: 120,
        safeZone: nextZone,
        updatedAt: serverTimestamp(),
      });

      const batch = writeBatch(db);
      for (const pid of Object.keys(curRoom.players)) {
        batch.update(doc(db, 'rooms', code, 'players', pid), {
          hp: 100,
          score: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          alive: true,
          knocked: false,
          bleedOutTimer: 0,
          reviverId: '',
          crouched: false,
          armorLevel: 0,
          helmetLevel: 0,
          medkits: 1,
          weapon: 'rifle',
          updatedAt: serverTimestamp(),
        });
      }

      const oldLootSnap = await getDocs(query(collection(db, 'rooms', code, 'loot'), limit(30)));
      oldLootSnap.forEach((d) => batch.delete(d.ref));

      const freshLoot = generateInitialLoot(nextZone.centerLat, nextZone.centerLng, 12);
      for (const item of freshLoot) {
        batch.set(doc(db, 'rooms', code, 'loot', item.id), {
          id: item.id,
          type: item.type,
          level: Math.round(item.level ?? 0),
          lat: clampLat(item.lat),
          lng: clampLng(item.lng),
          roundAngle: item.roundAngle,
          roundRing: item.roundRing,
          amount: Math.round(item.amount ?? 0),
          collected: false,
          isAirdrop: Boolean(item.isAirdrop),
          spawnedAt: Math.round(item.spawnedAt),
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `rooms/${code}`);
    }
  }, []);

  // Host-Authority Match Loop for Firestore Multiplayer (countdown + throttled safeZone + bleedout + zone damage)
  const isFsHost = Boolean(
    !isDemoMode &&
      roomMeta &&
      authUser?.uid &&
      roomMeta.hostId === authUser.uid &&
      activeRoomCode
  );

  useEffect(() => {
    if (!isFsHost || !activeRoomCode) return;
    const code = activeRoomCode;
    const uid = authUser!.uid;
    hostZoneTickCountRef.current = 0;

    const timer = window.setInterval(async () => {
      const curRoom = roomRef.current;
      if (!curRoom || curRoom.code !== code) return;

      if (curRoom.matchPhase === 'countdown') {
        const nextCountdown = Math.max(0, curRoom.countdownSec - 1);
        try {
          if (nextCountdown <= 0) {
            await updateDoc(doc(db, 'rooms', code), {
              matchPhase: 'playing',
              countdownSec: 0,
              matchStartTime: Date.now(),
              updatedAt: serverTimestamp(),
            });
          } else {
            await updateDoc(doc(db, 'rooms', code), {
              countdownSec: nextCountdown,
              updatedAt: serverTimestamp(),
            });
          }
        } catch {
          // Non-fatal transient error during countdown
        }
        return;
      }

      if (curRoom.matchPhase !== 'playing') return;

      hostZoneTickCountRef.current += 1;
      const { nextZone, justWarned30s, justShrunk } = stepSafeZone(curRoom.safeZone);
      const nextAirdropTimer = curRoom.nextAirdropTimer <= 1 ? 120 : curRoom.nextAirdropTimer - 1;
      const shouldSpawnAirdrop = curRoom.nextAirdropTimer <= 1;

      // Update local preview smoothly every second; persist safeZone to Firestore every 5s or on key phase transitions
      setRoomMeta((prev) =>
        prev && prev.code === code
          ? { ...prev, safeZone: nextZone, nextAirdropTimer }
          : prev
      );

      if (justWarned30s || justShrunk || hostZoneTickCountRef.current % 5 === 0) {
        updateDoc(doc(db, 'rooms', code), {
          safeZone: sanitizeSafeZone(nextZone),
          nextAirdropTimer: Math.round(nextAirdropTimer),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      if (shouldSpawnAirdrop) {
        const drop = spawnAirdropItem(
          nextZone.centerLat,
          nextZone.centerLng,
          nextZone.radiusMeters
        );
        setDoc(doc(db, 'rooms', code, 'loot', drop.id), {
          id: drop.id,
          type: drop.type,
          level: Math.round(drop.level ?? 3),
          lat: clampLat(drop.lat),
          lng: clampLng(drop.lng),
          roundAngle: drop.roundAngle,
          roundRing: drop.roundRing,
          amount: Math.round(drop.amount ?? 10),
          collected: false,
          isAirdrop: true,
          spawnedAt: Math.round(drop.spawnedAt),
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      // Zone damage & knocked bleed-out evaluation every 2 seconds (quota-friendly)
      if (hostZoneTickCountRef.current % 2 === 0) {
        const playersList = Object.values(curRoom.players);
        const zoneDmg = getZoneDamagePerSecond(nextZone.phase) * 2;
        const batch = writeBatch(db);
        let dirtyCount = 0;

        for (const p of playersList) {
          if (!p.alive) continue;

          if (p.knocked) {
            const nextBleed = Math.max(0, p.bleedOutTimer - 2);
            if (nextBleed <= 0) {
              batch.update(doc(db, 'rooms', code, 'players', p.id), {
                alive: false,
                knocked: false,
                bleedOutTimer: 0,
                deaths: p.deaths + 1,
                updatedAt: serverTimestamp(),
              });
              dirtyCount++;
            } else {
              batch.update(doc(db, 'rooms', code, 'players', p.id), {
                bleedOutTimer: nextBleed,
                updatedAt: serverTimestamp(),
              });
              dirtyCount++;
            }
            continue;
          }

          if (p.lat != null && p.lng != null) {
            const d = distanceMeters(
              p.lat,
              p.lng,
              nextZone.centerLat,
              nextZone.centerLng
            );
            if (d > nextZone.radiusMeters) {
              const hpAfter = Math.max(0, p.hp - zoneDmg);
              if (hpAfter === 0) {
                const allies = playersList.filter(
                  (a) => a.id !== p.id && a.team === p.team && a.alive && !a.knocked
                );
                if (allies.length > 0) {
                  batch.update(doc(db, 'rooms', code, 'players', p.id), {
                    hp: 0,
                    knocked: true,
                    bleedOutTimer: 60,
                    crouched: true,
                    updatedAt: serverTimestamp(),
                  });
                } else {
                  batch.update(doc(db, 'rooms', code, 'players', p.id), {
                    hp: 0,
                    alive: false,
                    deaths: p.deaths + 1,
                    updatedAt: serverTimestamp(),
                  });
                }
              } else {
                batch.update(doc(db, 'rooms', code, 'players', p.id), {
                  hp: hpAfter,
                  updatedAt: serverTimestamp(),
                });
              }
              dirtyCount++;
            }
          }
        }

        if (dirtyCount > 0) {
          batch.commit().catch(() => {});
        }
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isFsHost, activeRoomCode, authUser]);

  // Solo Demo simulation tick (countdown -> zone phases -> airdrops -> bot AI -> bleed-out -> win/loss)
  useEffect(() => {
    if (!isDemoMode) return;

    const interval = window.setInterval(() => {
      const pendingEvents: CombatEvent[] = [];
      let damagedMe = false;
      let justWarnedZone = false;

      setDemoRoom((prev) => {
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
            const dist = distanceMeters(
              p.lat,
              p.lng,
              nextZone.centerLat,
              nextZone.centerLng
            );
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
      if (damagedMe) soundEngine.playDamageTaken();
      if (justWarnedZone) soundEngine.playZoneWarning();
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
        setDemoRoom((prev) => {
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

      const code = activeCodeRef.current;
      const uid = auth.currentUser?.uid;
      if (!code || !uid) return;

      const hasImmediateField =
        patch.crouched !== undefined ||
        patch.weapon !== undefined ||
        patch.hp !== undefined ||
        patch.medkits !== undefined ||
        patch.armorLevel !== undefined ||
        patch.helmetLevel !== undefined;

      const now = Date.now();
      const prevSync = lastPlayerSyncRef.current;
      const nextLat = patch.lat !== undefined ? clampLat(patch.lat) : prevSync.lat;
      const nextLng = patch.lng !== undefined ? clampLng(patch.lng) : prevSync.lng;
      const nextHeading =
        patch.heading !== undefined ? normHeading(patch.heading) : prevSync.heading;

      if (!hasImmediateField) {
        const movedM =
          prevSync.lat !== 0
            ? distanceMeters(prevSync.lat, prevSync.lng, nextLat, nextLng)
            : 10;
        const turnedDeg = Math.abs(shortestAngleDiff(nextHeading, prevSync.heading));
        if (now - prevSync.at < 1000 || (movedM < 1.2 && turnedDeg < 6)) {
          return;
        }
      }

      const cleanPatch: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.lat !== undefined) cleanPatch.lat = nextLat;
      if (patch.lng !== undefined) cleanPatch.lng = nextLng;
      if (patch.accuracy !== undefined) cleanPatch.accuracy = clampAccuracy(patch.accuracy);
      if (patch.heading !== undefined) cleanPatch.heading = nextHeading;
      if (patch.crouched !== undefined) cleanPatch.crouched = patch.crouched;
      if (patch.weapon !== undefined) cleanPatch.weapon = patch.weapon;
      if (patch.hp !== undefined) cleanPatch.hp = Math.max(0, Math.min(100, Math.round(patch.hp)));
      if (patch.medkits !== undefined) cleanPatch.medkits = Math.max(0, Math.min(20, Math.round(patch.medkits)));
      if (patch.armorLevel !== undefined) cleanPatch.armorLevel = patch.armorLevel;
      if (patch.helmetLevel !== undefined) cleanPatch.helmetLevel = patch.helmetLevel;

      lastPlayerSyncRef.current = {
        lat: nextLat,
        lng: nextLng,
        heading: nextHeading,
        at: now,
      };

      updateDoc(doc(db, 'rooms', code, 'players', uid), cleanPatch).catch(() => {});
    },
    []
  );

  const pickupLoot = useCallback((item: LootItem) => {
    soundEngine.playPickup();

    if (isDemoRef.current) {
      setDemoRoom((prev) => {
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

    const code = activeCodeRef.current;
    const uid = auth.currentUser?.uid;
    const curRoom = roomRef.current;
    if (!code || !uid || !curRoom) return;
    const me = curRoom.players[uid];
    if (!me || !me.alive || me.knocked || item.collected) return;

    const batch = writeBatch(db);
    batch.update(doc(db, 'rooms', code, 'loot', item.id), {
      collected: true,
      updatedAt: serverTimestamp(),
    });

    const playerPatch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (item.type === 'medkit') playerPatch.medkits = Math.min(20, me.medkits + 1);
    else if (item.type === 'armor')
      playerPatch.armorLevel = Math.max(me.armorLevel, item.level ?? 1);
    else if (item.type === 'helmet')
      playerPatch.helmetLevel = Math.max(me.helmetLevel, item.level ?? 1);
    else if (item.type === 'rifle') playerPatch.weapon = 'rifle';
    else if (item.type === 'sniper') playerPatch.weapon = 'sniper';
    else if (item.type === 'loot_drop') {
      playerPatch.armorLevel = 3;
      playerPatch.helmetLevel = 3;
      playerPatch.weapon = 'sniper';
      playerPatch.medkits = Math.min(20, me.medkits + 1);
    }

    batch.update(doc(db, 'rooms', code, 'players', uid), playerPatch);
    batch.commit().catch((err) =>
      handleFirestoreError(err, OperationType.WRITE, `rooms/${code}/loot/${item.id}`)
    );
  }, []);

  const reviveTeammate = useCallback((targetId: string) => {
    soundEngine.playHeal();
    if (isDemoRef.current) {
      setDemoRoom((prev) => {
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

    const code = activeCodeRef.current;
    if (!code) return;
    updateDoc(doc(db, 'rooms', code, 'players', targetId), {
      knocked: false,
      hp: 40,
      bleedOutTimer: 0,
      reviverId: '',
      updatedAt: serverTimestamp(),
    }).catch((err) =>
      handleFirestoreError(err, OperationType.UPDATE, `rooms/${code}/players/${targetId}`)
    );
  }, []);

  const addWall = useCallback((lat: number, lng: number, angleDeg = 0) => {
    if (isDemoRef.current) {
      setDemoRoom((prev) => {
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

    const code = activeCodeRef.current;
    const uid = auth.currentUser?.uid;
    if (!code || !uid) return;
    const id = `wall_${Date.now()}`;
    const corners = buildWallCorners(lat, lng, 26, 10, angleDeg).map(([la, ln]) => ({
      lat: la,
      lng: ln,
    }));
    setDoc(doc(db, 'rooms', code, 'walls', id), {
      id,
      lat: clampLat(lat),
      lng: clampLng(lng),
      widthMeters: 26,
      heightMeters: 10,
      angleDeg,
      corners,
      createdBy: uid,
      createdAt: serverTimestamp(),
    }).catch((err) =>
      handleFirestoreError(err, OperationType.CREATE, `rooms/${code}/walls/${id}`)
    );
  }, []);

  const clearWalls = useCallback(async () => {
    if (isDemoRef.current) {
      setDemoRoom((prev) => (prev ? { ...prev, walls: [] } : prev));
      return;
    }
    const code = activeCodeRef.current;
    if (!code) return;
    try {
      const snap = await getDocs(query(collection(db, 'rooms', code, 'walls'), limit(25)));
      const batch = writeBatch(db);
      snap.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `rooms/${code}/walls`);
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
      const shotLat = opts.lat ?? shooter.lat;
      const shotLng = opts.lng ?? shooter.lng;
      const shotHeading = normHeading(opts.headingDeg ?? shooter.heading ?? 0);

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
        if (blocked) soundEngine.playBlockedWall();
        else if (dmg > 0 && target) soundEngine.playHit(hitZone === 'head');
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

      if (isDemoRef.current) {
        setDemoRoom((prev) => {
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
            nextPlayers[target.id] = {
              ...t,
              hp: nextHp,
              knocked: knocked ? true : killed ? false : t.knocked,
              bleedOutTimer: knocked ? 60 : killed ? 0 : t.bleedOutTimer,
              alive: killed ? false : t.alive,
              deaths: killed ? t.deaths + 1 : t.deaths,
              lastUpdated: now,
            };
            nextPlayers[curId] = {
              ...nextPlayers[curId],
              damageDealt: s.damageDealt + dmg,
              score: s.score + dmg + (killed ? 100 : 0),
              kills: killed ? s.kills + 1 : s.kills,
            };

            if (killed) {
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

      // Multiplayer Firestore Combat Resolution Batch
      const code = activeCodeRef.current;
      const uid = auth.currentUser?.uid;
      if (!code || !uid) return;

      const evtId = `evt_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const batch = writeBatch(db);

      batch.update(doc(db, 'rooms', code, 'players', uid), {
        lastShotAt: now,
        heading: shotHeading,
        ...(dmg > 0 && target
          ? {
              damageDealt: shooter.damageDealt + dmg,
              score: shooter.score + dmg + (killed ? 100 : 0),
              kills: killed ? shooter.kills + 1 : shooter.kills,
            }
          : {}),
        updatedAt: serverTimestamp(),
      });

      if (dmg > 0 && target) {
        const nextHp = Math.max(0, target.hp - dmg);
        batch.update(doc(db, 'rooms', code, 'players', target.id), {
          hp: nextHp,
          knocked: knocked ? true : killed ? false : target.knocked,
          bleedOutTimer: knocked ? 60 : killed ? 0 : target.bleedOutTimer,
          alive: killed ? false : target.alive,
          deaths: killed ? target.deaths + 1 : target.deaths,
          updatedAt: serverTimestamp(),
        });

        if (killed) {
          const enemiesLeft = Object.values(curRoom.players).some(
            (p) => p.id !== target!.id && p.team !== shooter.team && p.alive
          );
          if (!enemiesLeft) {
            batch.update(doc(db, 'rooms', code), {
              matchPhase: 'ended',
              winnerTeam: shooter.team,
              winnerName: shooter.name.slice(0, 40),
              updatedAt: serverTimestamp(),
            });
          }
        }
      }

      batch.set(doc(db, 'rooms', code, 'events', evtId), {
        id: evtId,
        shooterId: uid,
        shooterName: shooter.name.slice(0, 20),
        targetId: target ? target.id : '',
        targetName: target ? target.name.slice(0, 20) : '',
        blocked,
        reason: (reason || 'MISSED').slice(0, 64),
        damage: Math.max(0, Math.min(300, Math.round(dmg))),
        weapon: opts.weapon,
        hitZone,
        headshot: !blocked && dmg > 0 && hitZone === 'head',
        knocked,
        killed,
        mode: opts.mode,
        shooterLat: clampLat(shotLat ?? curRoom.safeZone.centerLat),
        shooterLng: clampLng(shotLng ?? curRoom.safeZone.centerLng),
        shooterHeading: shotHeading,
        impactLat: clampLat(impactLat ?? shotLat ?? curRoom.safeZone.centerLat),
        impactLng: clampLng(impactLng ?? shotLng ?? curRoom.safeZone.centerLng),
        createdAt: serverTimestamp(),
      });

      batch.commit().catch((err) =>
        handleFirestoreError(err, OperationType.WRITE, `rooms/${code}/events/${evtId}`)
      );
    },
    []
  );

  const awardLocalPoints = useCallback((points: number, isKill = false, dmg = 0) => {
    if (!isDemoRef.current) return;
    setDemoRoom((prev) => {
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
      setDemoRoom((prev) => {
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

    const code = activeCodeRef.current;
    const uid = auth.currentUser?.uid;
    if (!code || !uid) return;
    updateDoc(doc(db, 'rooms', code, 'players', uid), {
      hp: 100,
      alive: true,
      knocked: false,
      bleedOutTimer: 0,
      crouched: false,
      updatedAt: serverTimestamp(),
    }).catch((err) =>
      handleFirestoreError(err, OperationType.UPDATE, `rooms/${code}/players/${uid}`)
    );
  }, []);

  const currentPlayer =
    room && playerId ? room.players[playerId] ?? null : null;

  return {
    authReady,
    authUser,
    busyAuth,
    busyRoom,
    signInWithGoogle,
    signOutUser,
    room,
    playerId,
    currentPlayer,
    isDemoMode,
    connected: isDemoMode || Boolean(authUser && activeRoomCode),
    error,
    lastCombatEvent,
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
