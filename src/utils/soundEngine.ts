import { playRawSound, type SoundName } from './assets';
import type { WeaponId } from '../types/game';

class SoundEngine {
  public muted = false;
  public vibrationEnabled = true;

  public unlock() {
    // Browser audio unlock occurs automatically on user gesture when lwPlay triggers
  }

  public setSettings(soundEnabled: boolean, vibrationEnabled: boolean) {
    this.muted = !soundEnabled;
    this.vibrationEnabled = vibrationEnabled;
  }

  public vibrate(pattern: number | number[]) {
    if (!this.vibrationEnabled) return;
    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(pattern);
      }
    } catch {
      // Ignore on unsupported browsers
    }
  }

  public play(name: SoundName, vol = 0.8) {
    if (this.muted) return;
    playRawSound(name, vol);
  }

  public playWeaponFire(weapon: WeaponId) {
    if (weapon === 'rifle') {
      this.play('rifle', 0.72);
      this.vibrate(32);
    } else if (weapon === 'sniper') {
      this.play('sniper', 0.92);
      this.vibrate([70, 20, 40]);
    } else {
      this.play('gunshot', 0.8);
      this.vibrate(40);
    }
  }

  public playHit(headshot = false) {
    if (headshot) {
      this.play('headshot', 0.95);
      this.vibrate([40, 20, 60]);
    } else {
      this.play('hit', 0.8);
      this.vibrate(35);
    }
  }

  public playBlockedWall() {
    this.play('blocked', 0.8);
    this.vibrate([20, 30, 20]);
  }

  public playReload() {
    this.play('reload', 0.75);
    this.vibrate(25);
  }

  public playDamageTaken() {
    this.play('damage', 0.85);
    this.vibrate([85, 35, 70]);
  }

  public playZoneWarning() {
    this.play('zone', 0.85);
    this.vibrate([50, 40, 50]);
  }

  public playPickup() {
    this.play('pickup', 0.8);
    this.vibrate(20);
  }

  public playHeal() {
    this.play('heal', 0.85);
    this.vibrate(25);
  }

  public playVictory() {
    this.play('victory', 0.95);
    this.vibrate([80, 40, 80, 40, 140]);
  }

  public playDefeat() {
    this.play('defeat', 0.9);
    this.vibrate([120, 60, 120]);
  }

  public playExplosion() {
    this.play('explosion', 0.9);
    this.vibrate([70, 30, 90]);
  }

  public playPing() {
    this.play('ping', 0.6);
  }

  public playStep() {
    this.play('step', 0.35);
  }
}

export const soundEngine = new SoundEngine();
