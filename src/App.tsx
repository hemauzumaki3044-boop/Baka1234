import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  ExternalLink,
  LogIn,
  LogOut,
  MapPin,
  Maximize2,
  Minimize2,
  Radio,
  RotateCcw,
  Settings,
  Shield,
  Trophy,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { ARCameraArena } from './components/ARCameraArena';
import { MapArena } from './components/MapArena';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RoundMarkArena } from './components/RoundMarkArena';
import { useCompassHeading } from './hooks/useCompassHeading';
import { useGpsTracker } from './hooks/useGpsTracker';
import { useInterpolatedPlayers } from './hooks/useInterpolatedPlayers';
import { useRoomSync } from './hooks/useRoomSync';
import type {
  GameMode,
  GraphicsQuality,
  LootItem,
  TacticalStatus,
  TeamColor,
  UserSettings,
  WeaponId,
} from './types/game';
import { loadGameAssets } from './utils/assets';
import { soundEngine } from './utils/soundEngine';
import {
  WEAPON_SPECS,
  WeaponInventory,
  createInitialWeaponInventory,
} from './modules/weapons';
import {
  computePlayerRank,
  computeSurvivalTimeSec,
  formatDurationClock,
} from './modules/match';
import { PubgHud } from './modules/hud';

const DEFAULT_SETTINGS: UserSettings = {
  soundEnabled: true,
  vibrationEnabled: true,
  aimAssist: true,
  gpsDebug: false,
  graphicsQuality: 'medium',
};

export default function App() {
  const {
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
  } = useRoomSync();

  const [assetsReady, setAssetsReady] = useState(false);
  const [playerName, setPlayerName] = useState('Striker');
  const [team, setTeam] = useState<TeamColor>('red');
  const [mode, setMode] = useState<GameMode>('ar');
  const [joinCode, setJoinCode] = useState('');
  const [tacticalStatus, setTacticalStatus] =
    useState<TacticalStatus>('SCANNING');
  const [showSettings, setShowSettings] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const gps = useGpsTracker(true);
  const compass = useCompassHeading();
  const interpolatedPlayers = useInterpolatedPlayers(
    room?.players ?? {},
    playerId
  );

  const [settings, setSettings] = useState<UserSettings>(() => {
    try {
      const saved = localStorage.getItem('lightwar_settings_v3');
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          soundEnabled: parsed.soundEnabled ?? DEFAULT_SETTINGS.soundEnabled,
          vibrationEnabled:
            parsed.vibrationEnabled ?? DEFAULT_SETTINGS.vibrationEnabled,
          aimAssist: parsed.aimAssist ?? DEFAULT_SETTINGS.aimAssist,
          gpsDebug: parsed.gpsDebug ?? DEFAULT_SETTINGS.gpsDebug,
          graphicsQuality:
            parsed.graphicsQuality ?? DEFAULT_SETTINGS.graphicsQuality,
        };
      }
    } catch {
      // Ignore storage error
    }
    return DEFAULT_SETTINGS;
  });

  // Weapon, Ammo, Reload & Medkit State
  const [activeWeapon, setActiveWeapon] = useState<WeaponId>('rifle');
  const [inventory, setInventory] = useState<WeaponInventory>(
    createInitialWeaponInventory
  );
  const [reloading, setReloading] = useState(false);
  const [reloadProgress, setReloadProgress] = useState(0);
  const [healingProgress, setHealingProgress] = useState<number | null>(null);

  const reloadTimerRef = useRef<number | null>(null);
  const healTimerRef = useRef<number | null>(null);
  const playedEndSoundForRoomRef = useRef<string | null>(null);
  const inventoryRef = useRef(inventory);
  const reloadingRef = useRef(reloading);
  const activeWeaponRef = useRef(activeWeapon);
  const gpsRef = useRef(gps);
  const headingRef = useRef(compass.headingDeg);

  inventoryRef.current = inventory;
  reloadingRef.current = reloading;
  activeWeaponRef.current = activeWeapon;
  gpsRef.current = gps;
  headingRef.current = compass.headingDeg;

  // Preload LW_ASSETS sprites & sounds before gameplay
  useEffect(() => {
    let active = true;
    loadGameAssets().finally(() => {
      if (active) setAssetsReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Sync settings to soundEngine & localStorage
  useEffect(() => {
    soundEngine.setSettings(settings.soundEnabled, settings.vibrationEnabled);
    try {
      localStorage.setItem('lightwar_settings_v3', JSON.stringify(settings));
    } catch {
      // Ignore
    }
  }, [settings]);

  // Send filtered GPS + compass heading to server/room every 500ms while in a match
  const inRoom = Boolean(room && playerId);
  useEffect(() => {
    if (!inRoom) return;
    const syncTick = () => {
      const g = gpsRef.current;
      const patch: {
        lat?: number;
        lng?: number;
        accuracy?: number;
        heading?: number;
      } = {
        heading: headingRef.current,
      };
      if (g.lat != null && g.lng != null) {
        patch.lat = g.lat;
        patch.lng = g.lng;
        if (g.accuracy != null) patch.accuracy = g.accuracy;
      }
      updatePlayer(patch);
    };
    syncTick();
    const timer = window.setInterval(syncTick, 500);
    return () => window.clearInterval(timer);
  }, [inRoom, updatePlayer]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, []);

  const toggleFullscreenLandscape = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        const orient = screen.orientation as ScreenOrientation & {
          lock?: (o: string) => Promise<void>;
        };
        if (orient && typeof orient.lock === 'function') {
          await orient.lock('landscape').catch(() => {});
        }
      } else {
        const orient = screen.orientation as ScreenOrientation & {
          unlock?: () => void;
        };
        if (orient && typeof orient.unlock === 'function') {
          orient.unlock();
        }
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if fullscreen/orientation lock is blocked by browser or iframe policy
    }
  }, []);

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (reloadTimerRef.current !== null)
        window.clearInterval(reloadTimerRef.current);
      if (healTimerRef.current !== null)
        window.clearInterval(healTimerRef.current);
    };
  }, []);

  // Reset inventory cleanly whenever entering a new match or countdown
  useEffect(() => {
    if (room?.matchPhase === 'countdown') {
      setInventory(createInitialWeaponInventory());
      setActiveWeapon('rifle');
      setReloading(false);
      setReloadProgress(0);
      setHealingProgress(null);
      playedEndSoundForRoomRef.current = null;
    }
  }, [room?.code, room?.matchPhase]);

  // Play victory / defeat sound when match ends
  useEffect(() => {
    if (!room || room.matchPhase !== 'ended' || !currentPlayer) return;
    const key = `${room.code}_${room.matchStartTime}`;
    if (playedEndSoundForRoomRef.current === key) return;
    playedEndSoundForRoomRef.current = key;

    if (room.winnerTeam === currentPlayer.team) {
      soundEngine.playVictory();
    } else {
      soundEngine.playDefeat();
    }
  }, [room, currentPlayer]);

  const startReload = useCallback(
    (weaponOverride?: WeaponId) => {
      const targetWeapon = weaponOverride ?? activeWeaponRef.current;
      const spec = WEAPON_SPECS[targetWeapon];
      const slot = inventoryRef.current[targetWeapon];
      if (reloadingRef.current || slot.reserve <= 0 || slot.mag >= spec.magSize) {
        return;
      }

      soundEngine.playReload();
      reloadingRef.current = true;
      setReloading(true);
      setReloadProgress(0);

      if (reloadTimerRef.current !== null) {
        window.clearInterval(reloadTimerRef.current);
      }

      const startAt = Date.now();
      reloadTimerRef.current = window.setInterval(() => {
        const p = Math.min(1, (Date.now() - startAt) / spec.reloadTimeMs);
        setReloadProgress(p);
        if (p >= 1) {
          if (reloadTimerRef.current !== null) {
            window.clearInterval(reloadTimerRef.current);
            reloadTimerRef.current = null;
          }
          setInventory((cur) => {
            const s = cur[targetWeapon];
            const needed = spec.magSize - s.mag;
            const transfer = Math.min(needed, s.reserve);
            const next = {
              ...cur,
              [targetWeapon]: {
                ...s,
                mag: s.mag + transfer,
                reserve: s.reserve - transfer,
              },
            };
            inventoryRef.current = next;
            return next;
          });
          reloadingRef.current = false;
          setReloading(false);
          setReloadProgress(0);
        }
      }, 50);
    },
    []
  );

  const handleConsumeRound = useCallback((): boolean => {
    if (reloadingRef.current) return false;
    const weapon = activeWeaponRef.current;
    const slot = inventoryRef.current[weapon];
    if (slot.mag <= 0) {
      if (slot.reserve > 0) startReload(weapon);
      return false;
    }
    const nextMag = slot.mag - 1;
    const updatedSlot = { ...slot, mag: nextMag };
    const nextInv = { ...inventoryRef.current, [weapon]: updatedSlot };
    inventoryRef.current = nextInv;
    setInventory(nextInv);

    if (nextMag === 0 && slot.reserve > 0) {
      window.setTimeout(() => startReload(weapon), 120);
    }
    return true;
  }, [startReload]);

  const handleSwitchWeapon = (w: WeaponId) => {
    if (reloading) {
      if (reloadTimerRef.current !== null) {
        window.clearInterval(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      setReloading(false);
      setReloadProgress(0);
    }
    setActiveWeapon(w);
    updatePlayer({ weapon: w });
  };

  const handlePickupLoot = useCallback(
    (item: LootItem) => {
      pickupLoot(item);
      if (item.type === 'ammo_box') {
        setInventory((prev) => ({
          ...prev,
          [activeWeapon]: {
            ...prev[activeWeapon],
            reserve: prev[activeWeapon].reserve + (item.amount ?? 30),
          },
        }));
      } else if (item.type === 'rifle') {
        setInventory((prev) => ({
          ...prev,
          rifle: { ...prev.rifle, reserve: prev.rifle.reserve + 30 },
        }));
        setActiveWeapon('rifle');
      } else if (item.type === 'sniper') {
        setInventory((prev) => ({
          ...prev,
          sniper: { ...prev.sniper, reserve: prev.sniper.reserve + 10 },
        }));
        setActiveWeapon('sniper');
      } else if (item.type === 'loot_drop') {
        setInventory((prev) => ({
          ...prev,
          rifle: { ...prev.rifle, reserve: prev.rifle.reserve + 45 },
          sniper: { ...prev.sniper, reserve: prev.sniper.reserve + 10 },
        }));
        setActiveWeapon('sniper');
      }
    },
    [activeWeapon, pickupLoot]
  );

  const handleStartHeal = () => {
    if (
      !currentPlayer ||
      currentPlayer.medkits <= 0 ||
      currentPlayer.hp >= 100 ||
      healingProgress !== null
    ) {
      return;
    }
    soundEngine.playHeal();
    const startAt = Date.now();
    const duration = 3000; // 3s heal channel
    setHealingProgress(0);
    if (healTimerRef.current !== null) {
      window.clearInterval(healTimerRef.current);
    }
    healTimerRef.current = window.setInterval(() => {
      const p = Math.min(1, (Date.now() - startAt) / duration);
      setHealingProgress(p);
      if (p >= 1) {
        if (healTimerRef.current !== null) {
          window.clearInterval(healTimerRef.current);
          healTimerRef.current = null;
        }
        setHealingProgress(null);
        updatePlayer({
          hp: Math.min(100, currentPlayer.hp + 55),
          medkits: Math.max(0, currentPlayer.medkits - 1),
        });
      }
    }, 60);
  };

  const handleToggleCrouch = () => {
    if (!currentPlayer) return;
    soundEngine.unlock();
    soundEngine.vibrate(25);
    updatePlayer({ crouched: !currentPlayer.crouched });
  };

  const playersList = useMemo(
    () => (room ? Object.values(room.players) : []),
    [room]
  );

  const opponents = useMemo(
    () =>
      playersList.filter(
        (p) => p.id !== playerId && p.team !== currentPlayer?.team
      ),
    [playersList, playerId, currentPlayer?.team]
  );

  // Settings Modal Component
  const settingsModal = showSettings && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="max-h-[92vh] w-full max-w-sm overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl landscape:max-w-md landscape:p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-2xl font-bold tracking-wide text-white">
            Settings
          </h2>
          <button
            type="button"
            onClick={() => setShowSettings(false)}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-slate-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-sm">
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-200">Game Audio</span>
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({ ...s, soundEnabled: !s.soundEnabled }))
              }
              className={`min-h-[38px] rounded-xl px-4 text-xs font-bold ${
                settings.soundEnabled
                  ? 'bg-cyan-400 text-slate-950'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {settings.soundEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-200">Haptic Vibration</span>
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({
                  ...s,
                  vibrationEnabled: !s.vibrationEnabled,
                }))
              }
              className={`min-h-[38px] rounded-xl px-4 text-xs font-bold ${
                settings.vibrationEnabled
                  ? 'bg-cyan-400 text-slate-950'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {settings.vibrationEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium text-slate-200">
                Aim Assist Cone
              </div>
              <div className="text-[11px] text-slate-400">
                Wider hit cone for mobile GPS &amp; compass lock
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({ ...s, aimAssist: !s.aimAssist }))
              }
              className={`min-h-[38px] rounded-xl px-4 text-xs font-bold ${
                settings.aimAssist
                  ? 'bg-cyan-400 text-slate-950'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {settings.aimAssist ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium text-slate-200">
                GPS Debug Overlay
              </div>
              <div className="text-[11px] text-slate-400">
                Show accuracy, heading &amp; target bearings
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({ ...s, gpsDebug: !s.gpsDebug }))
              }
              className={`min-h-[38px] rounded-xl px-4 text-xs font-bold ${
                settings.gpsDebug
                  ? 'bg-cyan-400 text-slate-950'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {settings.gpsDebug ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
            <div>
              <div className="font-medium text-emerald-200">Friendly Fire</div>
              <div className="text-[11px] text-emerald-300/80">
                Teammates can never be damaged
              </div>
            </div>
            <span className="rounded-lg bg-emerald-500/20 px-2.5 py-1 font-mono-tabular text-xs font-bold text-emerald-300">
              ALWAYS OFF
            </span>
          </div>

          <div>
            <span className="block font-medium text-slate-200">
              Graphics Quality
            </span>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {(['low', 'medium', 'high'] as GraphicsQuality[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() =>
                    setSettings((s) => ({ ...s, graphicsQuality: q }))
                  }
                  className={`min-h-[38px] rounded-xl border text-xs font-bold uppercase ${
                    settings.graphicsQuality === q
                      ? 'border-cyan-400 bg-cyan-500/20 text-cyan-100'
                      : 'border-slate-800 bg-slate-950 text-slate-400'
                  }`}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  // Asset Loading Screen
  if (!assetsReady) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[#060B14] p-6 text-center">
        <div className="font-display text-4xl font-bold tracking-wider text-white">
          Light War AR
        </div>
        <p className="mt-2 text-xs font-medium tracking-wider text-cyan-300 uppercase">
          Loading Tactical Sprites &amp; Audio...
        </p>
      </div>
    );
  }

  // LOBBY SCREEN
  if (!room || !currentPlayer || !playerId) {
    return (
      <div className="flex h-full w-full flex-col overflow-y-auto bg-[#060B14] text-slate-100">
        {settingsModal}
        <header className="px-safe sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-slate-800/80 bg-[#060B14]/90 px-4 py-3 backdrop-blur-md md:px-8 landscape:py-2">
          <div className="font-display text-2xl font-bold tracking-wider text-white whitespace-nowrap shrink-0">
            Light War AR
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleFullscreenLandscape}
              aria-label="Fullscreen Landscape"
              title="Fullscreen Landscape"
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">Landscape</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({ ...s, soundEnabled: !s.soundEnabled }))
              }
              aria-label="Toggle audio"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-white"
            >
              {settings.soundEnabled ? (
                <Volume2 className="h-4 w-4" />
              ) : (
                <VolumeX className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              aria-label="Open Settings"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:text-white"
            >
              <Settings className="h-4 w-4" />
            </button>
            <PWAInstallButton />
          </div>
        </header>

        <main className="px-safe mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-6 md:px-8 md:py-10 landscape:justify-start landscape:py-4">
          <div className="mb-6 max-w-2xl landscape:mb-3">
            <h1 className="font-display text-4xl font-bold tracking-wide text-white text-balance md:text-5xl landscape:text-3xl">
              Battle Royale AR &amp; GPS Combat
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-400 md:text-base landscape:mt-1 landscape:text-xs">
              Equip Pistol, M416 Rifle, or AWM Sniper, loot armor &amp; airdrops across shrinking 4-phase Blue Zones, revive knocked teammates, and take cover behind real walls without ARCore.
            </p>
          </div>

          {!isOnline && (
            <div className="mb-4 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-xs font-medium text-amber-200">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>
                Offline mode active. Solo Skirmish &amp; Round Mark work offline.
              </span>
            </div>
          )}

          {error && (
            <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm font-medium text-rose-200">
              <p>{error}</p>
              {error.includes('Authorized Domains') && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const host = window.location.hostname;
                      navigator.clipboard?.writeText(host).catch(() => {});
                      setCopiedDomain(true);
                      window.setTimeout(() => setCopiedDomain(false), 2000);
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-400/40 bg-slate-950/70 px-3 py-1.5 text-xs font-semibold text-white hover:border-cyan-400/60"
                  >
                    {copiedDomain ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-cyan-300" />
                    )}
                    {copiedDomain
                      ? `Copied: ${window.location.hostname}`
                      : `Copy Domain (${window.location.hostname})`}
                  </button>
                  <a
                    href="https://console.firebase.google.com/project/carbon-dreamlet-tkx2q/authentication/settings"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Firebase Auth Settings
                  </a>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 landscape:grid-cols-2 landscape:gap-4">
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 md:p-6">
              <h2 className="font-display text-xl font-bold tracking-wide text-white">
                01. Operative &amp; GPS Config
              </h2>

              <div className="mt-4 space-y-5">
                <div>
                  <label
                    htmlFor="player-name"
                    className="block text-xs font-semibold text-slate-400"
                  >
                    Player Name
                  </label>
                  <input
                    id="player-name"
                    type="text"
                    maxLength={20}
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    placeholder="Enter callsign"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-cyan-400"
                  />
                </div>

                <div>
                  <span className="block text-xs font-semibold text-slate-400">
                    Squad Team
                  </span>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setTeam('red')}
                      className={`min-h-[44px] rounded-xl border px-4 py-2 text-sm font-semibold transition-colors ${
                        team === 'red'
                          ? 'border-rose-400 bg-rose-500/20 text-rose-100'
                          : 'border-slate-800 bg-slate-950 text-slate-400'
                      }`}
                    >
                      Red Squad
                    </button>
                    <button
                      type="button"
                      onClick={() => setTeam('blue')}
                      className={`min-h-[44px] rounded-xl border px-4 py-2 text-sm font-semibold transition-colors ${
                        team === 'blue'
                          ? 'border-blue-400 bg-blue-500/20 text-blue-100'
                          : 'border-slate-800 bg-slate-950 text-slate-400'
                      }`}
                    >
                      Blue Squad
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSettings((s) => ({ ...s, aimAssist: !s.aimAssist }))
                    }
                    className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                      settings.aimAssist
                        ? 'border-cyan-400 bg-cyan-500/20 text-cyan-100'
                        : 'border-slate-800 bg-slate-950 text-slate-400'
                    }`}
                  >
                    <div>Aim Assist</div>
                    <div className="text-[10px] opacity-80">
                      {settings.aimAssist ? 'Wider Cone ON' : 'Precision OFF'}
                    </div>
                  </button>

                  <div className="flex min-h-[44px] flex-col justify-center rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200">
                    <div>Friendly Fire</div>
                    <div className="font-mono-tabular text-[10px] text-emerald-300">
                      ALWAYS OFF
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/90 px-3.5 py-2.5 text-xs text-slate-300">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">GPS Sensor</span>
                    <span className="font-mono-tabular font-semibold text-cyan-300">
                      {gps.gpsActive
                        ? `${gps.quality} (±${gps.accuracy != null ? Math.round(gps.accuracy) : '?'}m)`
                        : 'Waiting for GPS / Using Arena Center'}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-slate-400">Compass Heading</span>
                    <span className="font-mono-tabular font-semibold text-white">
                      {compass.headingDeg}°
                    </span>
                  </div>
                </div>
              </div>
            </section>

            <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/70 p-5 md:p-6">
              <div className="space-y-5">
                <h2 className="font-display text-xl font-bold tracking-wide text-white">
                  02. Deploy &amp; Match Room
                </h2>

                <div>
                  <span className="block text-xs font-semibold text-slate-400">
                    Starting Arena
                  </span>
                  <div className="mt-1.5 grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'ar', label: 'AR Camera' },
                        { id: 'map', label: 'Map GPS' },
                        { id: 'round', label: 'Round Mark' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setMode(m.id)}
                        className={`min-h-[44px] rounded-xl border px-2 py-2 text-xs font-semibold ${
                          mode === m.id
                            ? 'border-cyan-400 bg-cyan-500/20 text-cyan-100'
                            : 'border-slate-800 bg-slate-950 text-slate-400'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="room-code"
                    className="block text-xs font-semibold text-slate-400"
                  >
                    Join Room (4-Digit Code)
                  </label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      id="room-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      value={joinCode}
                      onChange={(e) =>
                        setJoinCode(e.target.value.replace(/\D/g, ''))
                      }
                      placeholder="e.g. 4829"
                      className="font-mono-tabular min-h-[44px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-base tracking-widest text-white outline-none focus:border-cyan-400"
                    />
                    <button
                      type="button"
                      disabled={joinCode.length !== 4 || busyRoom || busyAuth}
                      onClick={() => {
                        soundEngine.unlock();
                        void joinRoom(
                          joinCode,
                          playerName.trim() || 'Operative',
                          team,
                          gps.lat ?? undefined,
                          gps.lng ?? undefined
                        );
                      }}
                      className="min-h-[44px] rounded-xl bg-slate-100 px-5 py-2 text-sm font-bold text-slate-950 hover:bg-white disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {busyRoom ? 'Joining...' : 'Join Room'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={busyRoom || busyAuth}
                    onClick={() => {
                      soundEngine.unlock();
                      void createRoom(
                        playerName.trim() || 'Host',
                        team,
                        gps.lat ?? undefined,
                        gps.lng ?? undefined
                      );
                    }}
                    className="min-h-[48px] rounded-xl bg-cyan-400 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
                  >
                    {busyRoom
                      ? 'Creating Room...'
                      : busyAuth
                        ? 'Signing In...'
                        : 'Create Multiplayer Room'}
                  </button>
                  <button
                    type="button"
                    disabled={busyRoom}
                    onClick={() => {
                      soundEngine.unlock();
                      startDemoSkirmish(
                        playerName.trim() || 'Operative',
                        team,
                        gps.lat ?? undefined,
                        gps.lng ?? undefined
                      );
                    }}
                    className="min-h-[48px] rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    Solo Skirmish (Bots)
                  </button>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-between gap-3 border-t border-slate-800 pt-4 text-xs">
                {authReady && authUser ? (
                  <>
                    <div className="min-w-0 truncate text-slate-300">
                      <span className="font-semibold text-emerald-300">Firebase Connected</span>
                      <span className="mx-1.5 text-slate-600">·</span>
                      <span className="truncate">{authUser.email || authUser.displayName}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void signOutUser()}
                      className="flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 text-[11px] font-semibold text-slate-300 hover:text-white"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </>
                ) : (
                  <>
                    <div className="text-slate-400">
                      Sign in with Google for cross-device Firebase rooms
                    </div>
                    <button
                      type="button"
                      disabled={busyAuth}
                      onClick={() => void signInWithGoogle()}
                      className="flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      <span>{busyAuth ? 'Connecting...' : 'Sign In'}</span>
                    </button>
                  </>
                )}
              </div>
            </section>
          </div>
        </main>
      </div>
    );
  }

  // MATCH RESULTS SCREEN (Victory / Defeat)
  const isVictory = room.winnerTeam === currentPlayer.team;
  const { rank, total } = computePlayerRank(playersList, playerId);
  const survivalSec = computeSurvivalTimeSec(room);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#060B14]">
      {settingsModal}

      <PubgHud
        room={room}
        interpolatedPlayers={interpolatedPlayers}
        playerId={playerId}
        currentPlayer={currentPlayer}
        isDemoMode={isDemoMode}
        mode={mode}
        onModeChange={setMode}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreenLandscape}
        headingDeg={compass.headingDeg}
        needsCalibration={compass.needsCalibration}
        gpsAccuracy={gps.accuracy}
        gpsQuality={gps.quality}
        rejectedJumps={gps.rejectedJumps}
        tacticalStatus={tacticalStatus}
        activeWeapon={activeWeapon}
        inventory={inventory}
        onSwitchWeapon={handleSwitchWeapon}
        healingProgress={healingProgress}
        onStartHeal={handleStartHeal}
        onReviveTeammate={reviveTeammate}
        lastCombatEvent={lastCombatEvent}
        settings={settings}
        onOpenSettings={() => setShowSettings(true)}
        onLeaveMatch={leaveRoom}
      />

      <main className="h-full w-full">
        {mode === 'ar' && (
          <ARCameraArena
            players={interpolatedPlayers}
            playerId={playerId}
            currentPlayer={currentPlayer}
            walls={room.walls}
            headingDeg={compass.headingDeg}
            compassPermissionNeeded={compass.permissionNeeded}
            onRequestCompassPermission={compass.requestCompassPermission}
            onNudgeHeading={compass.nudgeHeading}
            crouched={currentPlayer.crouched}
            onToggleCrouch={handleToggleCrouch}
            activeWeapon={activeWeapon}
            weaponMag={inventory[activeWeapon].mag}
            weaponReserve={inventory[activeWeapon].reserve}
            reloading={reloading}
            reloadProgress={reloadProgress}
            onConsumeRound={handleConsumeRound}
            onReload={() => startReload()}
            settings={settings}
            lastCombatEvent={lastCombatEvent}
            onFireShot={(opts) =>
              fireShot({
                mode: 'ar',
                weapon: opts.weapon,
                headingDeg: opts.headingDeg,
                lat: currentPlayer.lat,
                lng: currentPlayer.lng,
                scoped: opts.scoped,
                aimAssist: settings.aimAssist,
                time: Date.now(),
              })
            }
            onStatusChange={setTacticalStatus}
            canFire={
              room.matchPhase === 'playing' &&
              currentPlayer.alive &&
              !currentPlayer.knocked
            }
          />
        )}

        {mode === 'map' && (
          <MapArena
            room={room}
            interpolatedPlayers={interpolatedPlayers}
            playerId={playerId}
            currentPlayer={currentPlayer}
            headingDeg={compass.headingDeg}
            gpsActive={gps.gpsActive}
            lastCombatEvent={lastCombatEvent}
            activeWeapon={activeWeapon}
            weaponMag={inventory[activeWeapon].mag}
            weaponReserve={inventory[activeWeapon].reserve}
            reloading={reloading}
            onConsumeRound={handleConsumeRound}
            onReload={() => startReload()}
            onUpdatePosition={(lat, lng) => {
              gps.setManualPosition(lat, lng);
              updatePlayer({ lat, lng });
            }}
            onPickupLoot={handlePickupLoot}
            onToggleCrouch={handleToggleCrouch}
            onAddWall={addWall}
            onClearWalls={clearWalls}
            onFireShot={(opts) =>
              fireShot({
                mode: 'map',
                weapon: opts.weapon,
                headingDeg: opts.headingDeg,
                lat: currentPlayer.lat,
                lng: currentPlayer.lng,
                aimAssist: settings.aimAssist,
                time: Date.now(),
              })
            }
            onSwitchToAR={() => setMode('ar')}
            onStatusChange={setTacticalStatus}
            canFire={
              room.matchPhase === 'playing' &&
              currentPlayer.alive &&
              !currentPlayer.knocked
            }
          />
        )}

        {mode === 'round' && (
          <RoundMarkArena
            opponents={opponents}
            loot={room.loot}
            onPickupLoot={handlePickupLoot}
            crouched={currentPlayer.crouched}
            onToggleCrouch={handleToggleCrouch}
            activeWeapon={activeWeapon}
            weaponMag={inventory[activeWeapon].mag}
            weaponReserve={inventory[activeWeapon].reserve}
            reloading={reloading}
            reloadProgress={reloadProgress}
            onConsumeRound={handleConsumeRound}
            onReload={() => startReload()}
            settings={settings}
            onLocalScore={awardLocalPoints}
            onFireResult={(res) =>
              fireShot({
                targetId: res.targetId,
                mode: 'round',
                weapon: res.weapon,
                hitZone: res.hitZone,
                clientBlocked: res.clientBlocked,
                reason: res.reason,
                damage: res.damage,
              })
            }
            onStatusChange={setTacticalStatus}
            canFire={
              room.matchPhase === 'playing' &&
              currentPlayer.alive &&
              !currentPlayer.knocked
            }
          />
        )}
      </main>

      {/* 10s Match Countdown Overlay */}
      {room.matchPhase === 'countdown' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="max-h-[92vh] w-full max-w-xs overflow-y-auto rounded-2xl border border-cyan-400/50 bg-slate-900 p-6 text-center shadow-2xl landscape:max-w-sm landscape:p-4">
            <div className="text-xs font-bold tracking-widest text-cyan-300 uppercase">
              {isDemoMode ? 'Solo Skirmish Ready' : `Room #${room.code}`}
            </div>
            <div className="mt-2 font-mono-tabular text-6xl font-bold text-white landscape:text-5xl">
              {room.countdownSec}
            </div>
            <p className="mt-2 text-xs text-slate-400">
              Match dropping in {room.countdownSec}s. Check weapons &amp; prepare cover.
            </p>
            {currentPlayer.isHost && (
              <button
                type="button"
                onClick={startMatchNow}
                className="mt-5 min-h-[46px] w-full rounded-xl bg-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-300 landscape:mt-3"
              >
                Deploy Now
              </button>
            )}
          </div>
        </div>
      )}

      {/* Eliminated mid-match respawn when squad still fighting */}
      {room.matchPhase === 'playing' && !currentPlayer.alive && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="max-h-[92vh] w-full max-w-xs overflow-y-auto rounded-2xl border border-rose-500/40 bg-slate-900 p-6 text-center shadow-2xl landscape:p-4">
            <Shield className="mx-auto h-10 w-10 text-rose-400" />
            <h2 className="mt-3 font-display text-2xl font-bold tracking-wide text-white">
              Operative Down
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Your squad is still in the match. Re-deploy to continue fighting.
            </p>
            <button
              type="button"
              onClick={respawnSelf}
              className="mt-5 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-cyan-400 px-4 py-3 text-sm font-bold text-slate-950"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Re-deploy (100 HP)</span>
            </button>
          </div>
        </div>
      )}

      {/* Match Results Screen: Winner Winner / Defeat */}
      {room.matchPhase === 'ended' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-4 backdrop-blur-md">
          <div
            className={`max-h-[92vh] w-full max-w-sm overflow-y-auto rounded-2xl border p-6 text-center shadow-2xl landscape:max-w-lg landscape:p-4 ${
              isVictory
                ? 'border-amber-400/60 bg-slate-900'
                : 'border-rose-500/50 bg-slate-900'
            }`}
          >
            <Trophy
              className={`mx-auto h-12 w-12 landscape:h-9 landscape:w-9 ${
                isVictory ? 'text-amber-400' : 'text-rose-400'
              }`}
            />
            <h2 className="mt-3 font-display text-3xl font-bold tracking-wide text-white landscape:mt-1.5 landscape:text-2xl">
              {isVictory ? 'WINNER WINNER!' : 'BETTER LUCK NEXT TIME'}
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              {isVictory
                ? 'Your squad secured the tactical zone.'
                : `${room.winnerName || 'Enemy Squad'} won this round.`}
            </p>

            <div className="mt-5 grid grid-cols-2 gap-2.5 text-left font-mono-tabular landscape:mt-3 landscape:grid-cols-4 landscape:gap-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 landscape:p-2">
                <div className="text-[10px] text-slate-400 uppercase">Rank</div>
                <div className="mt-0.5 text-lg font-bold text-amber-300 landscape:text-base">
                  #{rank} / {total}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 landscape:p-2">
                <div className="text-[10px] text-slate-400 uppercase">Kills</div>
                <div className="mt-0.5 text-lg font-bold text-white landscape:text-base">
                  {currentPlayer.kills}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 landscape:p-2">
                <div className="text-[10px] text-slate-400 uppercase">
                  Damage
                </div>
                <div className="mt-0.5 text-lg font-bold text-cyan-300 landscape:text-base">
                  {currentPlayer.damageDealt}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 landscape:p-2">
                <div className="text-[10px] text-slate-400 uppercase">
                  Survived
                </div>
                <div className="mt-0.5 text-lg font-bold text-white landscape:text-base">
                  {formatDurationClock(survivalSec)}
                </div>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2.5 landscape:mt-3 landscape:flex-row">
              {(currentPlayer.isHost || isDemoMode) && (
                <button
                  type="button"
                  onClick={resetMatch}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-amber-300 landscape:min-h-[42px] landscape:py-2"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Play Again</span>
                </button>
              )}
              <button
                type="button"
                onClick={leaveRoom}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-700 landscape:min-h-[42px] landscape:py-2"
              >
                Return to Lobby
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Mode Switcher Thumb Bar (Portrait only; Landscape uses top HUD switcher) */}
      <nav className="pb-safe pointer-events-auto fixed right-0 bottom-0 left-0 z-30 border-t border-slate-800/80 bg-[#060B14]/95 backdrop-blur-md landscape:hidden">
        <div className="mx-auto grid h-14 max-w-lg grid-cols-3 items-center px-2">
          <button
            type="button"
            onClick={() => setMode('ar')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition-colors ${
              mode === 'ar'
                ? 'text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Camera className="h-4 w-4" />
            <span>AR Fire</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('map')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition-colors ${
              mode === 'map'
                ? 'text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <MapPin className="h-4 w-4" />
            <span>Map GPS</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('round')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition-colors ${
              mode === 'round'
                ? 'text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Radio className="h-4 w-4" />
            <span>Round Mark</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
