// Economia: aur, venit și upgrade-urile pe care le cumpără fiecare imperiu.

import type { CivDef } from './civs';
import { CLASS_NAMES } from './counters';

export const ECONOMY = {
  startGold: 200,
  /** Aur pe secundă, fără niciun upgrade. */
  baseIncome: 3,
  /** Aur pe secundă în plus pentru fiecare nivel de „Trade Routes”. */
  incomePerTrade: 1.5,
  /** Aur pentru distrugerea unui castel. */
  castleBounty: 250,
  /** „Reinforcements”: un val în plus, trimis imediat. Costul crește cu numărul valului (valurile cresc și ele). */
  reinforcementBase: 250,
  reinforcementPerWave: 25,
};

export function reinforcementCost(wave: number): number {
  return ECONOMY.reinforcementBase + ECONOMY.reinforcementPerWave * wave;
}

/** Efectul fiecărui nivel de upgrade. */
export const EFFECTS = {
  attackPerLevel: 0.1,
  armorPerLevel: 1,
  fortifyHpPerLevel: 0.25,
  fortifyDamagePerLevel: 0.2,
};

export type UpgradeId = 'attack' | 'armor' | 'tier' | 'levyMelee' | 'levyRanged' | 'fortify' | 'trade' | 'formation';

/** Upgrade-urile din același grup împart nivelul maxim și costul (de ex. Conscription: infanterie sau arcași). */
export type UpgradePool = 'conscription';

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  /** Nivelul maxim; pentru un grup, e nivelul maxim al întregului grup. */
  maxLevel: number;
  pool?: UpgradePool;
  /** Costul pentru a trece de la nivelul `level` la `level + 1`. */
  cost(level: number): number;
  /** Ce face următorul nivel (textul din magazin). */
  describe(level: number, civ: CivDef): string;
}

export const UPGRADES: UpgradeDef[] = [
  {
    id: 'tier',
    name: 'Barracks',
    maxLevel: 2,
    cost: (l) => [450, 1000][l],
    describe: (l, civ) => {
      const u = l === 0 ? civ.units.heavy : civ.units.siege;
      return `Tier ${l + 2}: unlocks the ${u.name} (${CLASS_NAMES[u.unitClass].toLowerCase()}), one per lane each wave`;
    },
  },
  {
    id: 'attack',
    name: 'Forged Weapons',
    maxLevel: 10,
    cost: (l) => 100 + 70 * l,
    describe: () => `+${Math.round(EFFECTS.attackPerLevel * 100)}% damage for all your units`,
  },
  {
    id: 'armor',
    name: 'Tempered Armor',
    maxLevel: 10,
    cost: (l) => 100 + 70 * l,
    describe: () => `+${EFFECTS.armorPerLevel} armor for all your units`,
  },
  // Conscription: la fiecare nivel alegi ce recrutezi (de ex. 2 niveluri de infanterie, apoi un arcaș).
  {
    id: 'levyMelee',
    name: 'Conscription',
    pool: 'conscription',
    maxLevel: 5,
    cost: (l) => 150 + 120 * l,
    describe: (_l, civ) => `+1 ${civ.units.melee.name} per lane each wave`,
  },
  {
    id: 'levyRanged',
    name: 'Conscription',
    pool: 'conscription',
    maxLevel: 5,
    cost: (l) => 150 + 120 * l,
    describe: (_l, civ) => `+1 ${civ.units.ranged.name} per lane each wave`,
  },
  {
    id: 'fortify',
    name: 'Fortify Castle',
    maxLevel: 5,
    cost: (l) => 200 + 120 * l,
    describe: () =>
      `+${Math.round(EFFECTS.fortifyHpPerLevel * 100)}% castle health, +${Math.round(EFFECTS.fortifyDamagePerLevel * 100)}% castle damage`,
  },
  // Formațiile de luptă: fără ele, fiecare soldat merge cu viteza lui și grupul se întinde pe culoar.
  // Costul e provizoriu (fără balansare deocamdată).
  {
    id: 'formation',
    name: 'Battle Formations',
    maxLevel: 1,
    cost: () => 300,
    describe: () =>
      'Each lane group marches in ranks (melee in front, archers behind) at the pace of its slowest soldier, and halts to fight together',
  },
  {
    id: 'trade',
    name: 'Trade Routes',
    maxLevel: 5,
    cost: (l) => 120 + 90 * l,
    describe: () => `+${ECONOMY.incomePerTrade} gold per second`,
  },
];

export const UPGRADE_BY_ID: Record<UpgradeId, UpgradeDef> = Object.fromEntries(UPGRADES.map((u) => [u.id, u])) as Record<
  UpgradeId,
  UpgradeDef
>;

export type UpgradeLevels = Record<UpgradeId, number>;

export function emptyLevels(): UpgradeLevels {
  return { attack: 0, armor: 0, tier: 0, levyMelee: 0, levyRanged: 0, fortify: 0, trade: 0, formation: 0 };
}

/** Nivelul care contează pentru cost și pentru nivelul maxim: al grupului, dacă upgrade-ul face parte dintr-unul. */
export function upgradeLevel(levels: UpgradeLevels, id: UpgradeId): number {
  const pool = UPGRADE_BY_ID[id].pool;
  if (!pool) return levels[id];
  return UPGRADES.filter((u) => u.pool === pool).reduce((sum, u) => sum + levels[u.id], 0);
}
