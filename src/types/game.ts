export type TeamColor = 'red' | 'blue';
export type GameMode = 'ar' | 'map' | 'round';

export type WeaponId = 'pistol' | 'rifle' | 'sniper';
export type HitZone = 'head' | 'body' | 'legs';
export type LootType =
  | 'medkit'
  | 'ammo_box'
  | 'armor'
  | 'helmet'
  | 'rifle'
  | 'sniper'
  | 'loot_drop';

export type MatchPhase = 'lobby' | 'countdown' | 'playing' | 'ended';
export type GraphicsQuality = 'low' | 'medium' | 'high';
export type GpsQuality = 'Good' | 'Medium' | 'Poor';

export interface UserSettings {
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  aimAssist: boolean;
  gpsDebug: boolean;
  graphicsQuality: GraphicsQuality;
}

export interface PlayerState {
  id: string;
  name: string;
  team: TeamColor;
  hp: number;
  score: number;
  kills: number;
  deaths: number;
  damageDealt: number;
  alive: boolean;
  knocked: boolean;
  bleedOutTimer: number;
  reviverId: string | null;
  crouched: boolean;
  armorLevel: 0 | 1 | 2 | 3;
  helmetLevel: 0 | 1 | 2 | 3;
  medkits: number;
  weapon: WeaponId;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  heading: number | null;
  lastShotAt?: number;
  isHost: boolean;
  isBot?: boolean;
  lastUpdated: number;
}

export interface WallObstacle {
  id: string;
  lat: number;
  lng: number;
  widthMeters: number;
  heightMeters: number;
  angleDeg: number;
  corners: [number, number][];
  createdBy: string;
}

export interface LootItem {
  id: string;
  type: LootType;
  level?: 1 | 2 | 3;
  lat: number;
  lng: number;
  roundAngle: number;
  roundRing: number;
  amount?: number;
  collected: boolean;
  isAirdrop?: boolean;
  spawnedAt: number;
}

export interface KillFeedEntry {
  id: string;
  killerName: string;
  victimName: string;
  weaponName: string;
  headshot: boolean;
  timestamp: number;
}

export interface SafeZoneState {
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  nextCenterLat: number;
  nextCenterLng: number;
  nextRadiusMeters: number;
  shrinkTimer: number;
  phase: number;
}

export interface RoomState {
  code: string;
  hostId: string;
  players: Record<string, PlayerState>;
  walls: WallObstacle[];
  loot: LootItem[];
  killFeed: KillFeedEntry[];
  safeZone: SafeZoneState;
  matchPhase: MatchPhase;
  countdownSec: number;
  matchStartTime: number | null;
  winnerTeam: TeamColor | null;
  winnerName: string | null;
  nextAirdropTimer: number;
  createdAt: number;
}

export interface CombatEvent {
  id: string;
  shooterId: string;
  shooterName: string;
  targetId: string | null;
  targetName: string | null;
  blocked: boolean;
  reason: string;
  damage: number;
  weapon: WeaponId;
  hitZone?: HitZone;
  headshot?: boolean;
  knocked?: boolean;
  killed?: boolean;
  mode: GameMode;
  shooterLat?: number | null;
  shooterLng?: number | null;
  shooterHeading?: number | null;
  impactLat?: number | null;
  impactLng?: number | null;
  timestamp: number;
}

export type TacticalStatus =
  | 'SCANNING'
  | 'ENEMY SPOTTED'
  | 'TARGET LOCKED'
  | 'COVER / BLOCKED';
