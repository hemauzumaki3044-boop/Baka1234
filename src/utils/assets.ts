export type SpriteName =
  | 'player_gun'
  | 'enemy_drone'
  | 'enemy_soldier'
  | 'bullet_tracer'
  | 'muzzle_flash'
  | 'crosshair'
  | 'hit_marker'
  | 'headshot_marker'
  | 'medkit'
  | 'ammo_box'
  | 'armor'
  | 'helmet'
  | 'loot_drop'
  | 'wall_block'
  | 'spark'
  | 'player_marker'
  | 'enemy_marker'
  | 'icon_fire'
  | 'icon_reload'
  | 'icon_crouch';

export type SoundName =
  | 'gunshot'
  | 'rifle'
  | 'sniper'
  | 'laser'
  | 'reload'
  | 'hit'
  | 'headshot'
  | 'blocked'
  | 'damage'
  | 'zone'
  | 'victory'
  | 'defeat'
  | 'heal'
  | 'pickup'
  | 'step'
  | 'explosion'
  | 'ping';

interface LwAssetsData {
  sprites: Record<string, string>;
  sounds: Record<string, string>;
}

declare const LW_ASSETS: LwAssetsData | undefined;
declare const LW_IMG: Record<string, HTMLImageElement> | undefined;
declare const LW_SND: Record<string, HTMLAudioElement> | undefined;
declare function lwLoadAssets(): Promise<void>;
declare function lwPlay(name: string, vol?: number): void;

let loadPromise: Promise<void> | null = null;
let assetsLoaded = false;

export function loadGameAssets(): Promise<void> {
  if (assetsLoaded) return Promise.resolve();
  if (!loadPromise) {
    if (typeof lwLoadAssets === 'function') {
      loadPromise = lwLoadAssets()
        .then(() => {
          assetsLoaded = true;
        })
        .catch(() => {
          assetsLoaded = true;
        });
    } else {
      assetsLoaded = true;
      loadPromise = Promise.resolve();
    }
  }
  return loadPromise;
}

export function getSprite(name: SpriteName): HTMLImageElement | null {
  try {
    if (typeof LW_IMG !== 'undefined' && LW_IMG && LW_IMG[name]) {
      const img = LW_IMG[name];
      if (img && img.complete && img.naturalWidth > 0) return img;
    }
  } catch {
    // Global asset dictionary not yet initialized
  }
  return null;
}

export function getSpriteSrc(name: SpriteName): string | undefined {
  try {
    if (typeof LW_ASSETS !== 'undefined' && LW_ASSETS?.sprites?.[name]) {
      return LW_ASSETS.sprites[name];
    }
  } catch {
    // Ignore
  }
  return undefined;
}

export function playRawSound(name: SoundName, vol = 0.8): void {
  try {
    if (typeof lwPlay === 'function') {
      lwPlay(name, vol);
    }
  } catch {
    // Ignore audio play failures before user gesture
  }
}
