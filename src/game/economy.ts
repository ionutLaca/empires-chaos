// Economia: aur, venit și upgrade-urile pe care le cumpără fiecare imperiu: la castel (pentru toată armata și cetatea)
// sau la o baracă (doar pentru culoarul ei).

import { describeSpell, type CivDef, type WaveKind } from './civs';
import { CLASS_NAMES } from './counters';

export const ECONOMY = {
  startGold: 200,
  /** Aur pe secundă, fără niciun upgrade. */
  baseIncome: 3,
  /** Aur pe secundă în plus pentru fiecare nivel de „Trade Routes”. */
  incomePerTrade: 1.5,
  /** Aur pentru distrugerea unui castel. */
  castleBounty: 250,
  /** Aur pentru distrugerea unui turn de apărare. */
  towerBounty: 80,
  /** Aur pentru distrugerea unei barăci. */
  barracksBounty: 100,
};

/** Efectul fiecărui nivel de upgrade. */
export const EFFECTS = {
  attackPerLevel: 0.1,
  armorPerLevel: 1,
  fortifyHpPerLevel: 0.25,
  fortifyDamagePerLevel: 0.2,
  /** Viață refăcută pe secundă de castel, pentru fiecare nivel de „Fortify Castle”. */
  fortifyRegenPerLevel: 4,
  /** Viață refăcută pe secundă de fiecare turn de apărare și baracă, pentru fiecare nivel de „Fortify Castle”. */
  fortifyTowerRegenPerLevel: 2,
  /** Cu cât mai puține daune iau soldații tăi care luptă lângă cetatea ta, pentru fiecare nivel de „Fortify Castle”. */
  fortifyGuardPerLevel: 0.06,
};

/** Upgrade-urile de la castel: ajută toată armata și cetatea. */
export type CastleUpgradeId = 'attack' | 'armor' | 'fortify' | 'trade';
/** Upgrade-urile de la o baracă: contează doar pentru valurile de pe culoarul ei. */
export type BarracksUpgradeId = 'tier' | 'levy';
export type UpgradeId = CastleUpgradeId | BarracksUpgradeId;

export interface UpgradeDef {
  id: UpgradeId;
  /** Clădirea la care se cumpără. */
  at: 'castle' | 'barracks';
  name: string;
  maxLevel: number;
  /** Nivelul barăcii (0 = Tier 1) de care e nevoie pentru nivelul `level + 1`; lipsește = fără condiție. */
  tierNeeded?(level: number): number;
  /** Costul pentru a trece de la nivelul `level` la `level + 1`. */
  cost(level: number): number;
  /** Ce face următorul nivel (textul din magazin). */
  describe(level: number, civ: CivDef): string;
}

/**
 * Conscription: soldații recrutați vin într-o ordine fixă (nu se alege). Fiecare nivel cumpărat la o baracă adaugă
 * încă o unitate de tipul lui la fiecare val de pe culoarul ei. Un bloc începe doar când baraca a ajuns la tier-ul lui:
 * întâi unitatea nou deblocată (cavaleria la Tier 2, asediul la Tier 3), apoi iar pedestraș, arcaș, preot
 * și așa mai departe.
 */
export const LEVY_BLOCKS: { tier: number; kinds: WaveKind[] }[] = [
  { tier: 0, kinds: ['melee', 'ranged', 'priest', 'melee', 'ranged'] },
  { tier: 1, kinds: ['heavy', 'melee', 'ranged', 'priest', 'heavy'] },
  { tier: 2, kinds: ['siege', 'melee', 'ranged', 'priest', 'heavy', 'siege'] },
];

/** Ce aduce fiecare nivel de Conscription, în ordine (nivelul 1 = LEVY_ORDER[0]). */
export const LEVY_ORDER: WaveKind[] = LEVY_BLOCKS.flatMap((b) => b.kinds);

const LEVY_TIER: number[] = LEVY_BLOCKS.flatMap((b) => b.kinds.map(() => b.tier));

/**
 * Prețul unui nivel de Conscription = prețul unității + LEVY_PRICE_STEP pentru fiecare nivel deja cumpărat la aceeași
 * baracă. Preoții costă cât un soldat, unitățile grele cât doi, mașinile de asediu și mai mult (ca la aurul primit când
 * mor).
 */
export const LEVY_UNIT_PRICE: Record<WaveKind, number> = { melee: 50, ranged: 50, priest: 50, heavy: 100, siege: 135 };
export const LEVY_PRICE_STEP = 35;

/** Câte unități de un anumit tip adaugă, la fiecare val, primele `level` niveluri de Conscription ale unei barăci. */
export function levyCount(level: number, kind: WaveKind): number {
  let n = 0;
  for (let i = 0; i < Math.min(level, LEVY_ORDER.length); i++) if (LEVY_ORDER[i] === kind) n++;
  return n;
}

/**
 * Prețul upgrade-urilor de luptă de la castel, același la toate trei (Forged Weapons, Tempered Armor, Fortify Castle):
 * apărarea trebuie să fie o alegere la fel de bună ca atacul.
 */
const battlePrice = (level: number) => 100 + 70 * level;

export const UPGRADES: UpgradeDef[] = [
  {
    id: 'tier',
    at: 'barracks',
    name: 'Upgrade Barracks',
    maxLevel: 2,
    cost: (l) => [150, 350][l],
    describe: (l, civ) => {
      const u = l === 0 ? civ.units.heavy : civ.units.siege;
      const unlock = `Tier ${l + 2}: unlocks the ${u.name} (${CLASS_NAMES[u.unitClass].toLowerCase()}), one in each wave on this lane`;
      return l === 0 ? unlock : `${unlock}, plus a second ${civ.units.heavy.name}`;
    },
  },
  {
    id: 'levy',
    at: 'barracks',
    name: 'Conscription',
    maxLevel: LEVY_ORDER.length,
    tierNeeded: (l) => LEVY_TIER[l] ?? 0,
    cost: (l) => LEVY_UNIT_PRICE[LEVY_ORDER[l]] + LEVY_PRICE_STEP * l,
    describe: (l, civ) => {
      const u = civ.units[LEVY_ORDER[l]];
      const unit = `+1 ${u.name} (${CLASS_NAMES[u.unitClass].toLowerCase()}) in each wave on this lane`;
      return u.spell ? `${unit}. ${describeSpell(u)}` : unit;
    },
  },
  {
    id: 'attack',
    at: 'castle',
    name: 'Forged Weapons',
    maxLevel: 10,
    cost: battlePrice,
    describe: () => `+${Math.round(EFFECTS.attackPerLevel * 100)}% damage for all your units`,
  },
  {
    id: 'armor',
    at: 'castle',
    name: 'Tempered Armor',
    maxLevel: 10,
    cost: battlePrice,
    describe: () => `+${EFFECTS.armorPerLevel} armor for all your units`,
  },
  {
    id: 'fortify',
    at: 'castle',
    name: 'Fortify Castle',
    maxLevel: 5,
    cost: battlePrice,
    describe: (l) =>
      `+${Math.round(EFFECTS.fortifyHpPerLevel * 100)}% health for your castle, towers and barracks, +${Math.round(EFFECTS.fortifyDamagePerLevel * 100)}% damage for ` +
      `your castle and towers; castle regenerates ${EFFECTS.fortifyRegenPerLevel * (l + 1)} HP/s, towers and barracks ${EFFECTS.fortifyTowerRegenPerLevel * (l + 1)} HP/s. ` +
      `Your units take ${Math.round(EFFECTS.fortifyGuardPerLevel * (l + 1) * 100)}% less damage while they fight near your fortress (as far as Castle Wrath reaches)`,
  },
  {
    id: 'trade',
    at: 'castle',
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

export const isBarracksUpgrade = (id: UpgradeId): id is BarracksUpgradeId => UPGRADE_BY_ID[id].at === 'barracks';

/** Nivelurile cumpărate la castel, pentru tot imperiul. */
export type CastleLevels = Record<CastleUpgradeId, number>;
/** Nivelurile cumpărate la o baracă, pentru culoarul ei. */
export type BarracksLevels = Record<BarracksUpgradeId, number>;

export const emptyCastleLevels = (): CastleLevels => ({ attack: 0, armor: 0, fortify: 0, trade: 0 });
export const emptyBarracksLevels = (): BarracksLevels => ({ tier: 0, levy: 0 });
