import type { LootItem, LootType } from '../types/game.ts';

function randId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

const STANDARD_LOOT_POOL: Array<{
  type: LootType;
  level?: 1 | 2 | 3;
  amount?: number;
}> = [
  { type: 'medkit', amount: 1 },
  { type: 'ammo_box', amount: 30 },
  { type: 'armor', level: 1 },
  { type: 'armor', level: 2 },
  { type: 'helmet', level: 1 },
  { type: 'helmet', level: 2 },
  { type: 'rifle', amount: 30 },
  { type: 'sniper', amount: 5 },
];

export function generateInitialLoot(
  centerLat: number,
  centerLng: number,
  count = 12
): LootItem[] {
  const items: LootItem[] = [];
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const entry = STANDARD_LOOT_POOL[i % STANDARD_LOOT_POOL.length];
    const angle = (i * Math.PI * 2) / count + (Math.random() - 0.5) * 0.4;
    const distScale = 0.00018 + Math.random() * 0.00085;
    items.push({
      id: randId('loot'),
      type: entry.type,
      level: entry.level,
      amount: entry.amount,
      lat: centerLat + Math.sin(angle) * distScale,
      lng: centerLng + Math.cos(angle) * distScale,
      roundAngle: angle,
      roundRing: 0.24 + Math.random() * 0.62,
      collected: false,
      isAirdrop: false,
      spawnedAt: now,
    });
  }
  return items;
}

export function spawnAirdropItem(
  centerLat: number,
  centerLng: number,
  radiusMeters: number
): LootItem {
  const angle = Math.random() * Math.PI * 2;
  const distM = Math.random() * Math.max(20, radiusMeters * 0.55);
  const dLat = (distM / 111320) * Math.sin(angle);
  const dLng =
    (distM / (111320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180)))) *
    Math.cos(angle);

  return {
    id: randId('airdrop'),
    type: 'loot_drop',
    level: 3,
    amount: 10,
    lat: centerLat + dLat,
    lng: centerLng + dLng,
    roundAngle: angle,
    roundRing: 0.35 + Math.random() * 0.35,
    collected: false,
    isAirdrop: true,
    spawnedAt: Date.now(),
  };
}

export function getLootLabel(item: LootItem): string {
  switch (item.type) {
    case 'medkit':
      return 'Medkit';
    case 'ammo_box':
      return 'Ammo +30';
    case 'armor':
      return `Armor Lv.${item.level ?? 1}`;
    case 'helmet':
      return `Helmet Lv.${item.level ?? 1}`;
    case 'rifle':
      return 'M416 Rifle';
    case 'sniper':
      return 'AWM Sniper';
    case 'loot_drop':
      return 'Airdrop Crate';
    default:
      return 'Supply';
  }
}
