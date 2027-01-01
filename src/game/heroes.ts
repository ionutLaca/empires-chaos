// Eroii: câte unul pentru fiecare imperiu. Se cumpără cu aur, pleacă din castel pe culoarul ales de jucător
// și luptă singuri, ca restul armatei. Fiecare erou are o aură (mereu activă, ajută aliații din jur)
// și două abilități, pe care le folosește singur când are sens (pe culoare unitățile nu se controlează direct).

import type { CivId, UnitModel, UnitStats } from './civs';

/** Un efect temporar (sau aura) asupra unei unități: toate câmpurile sunt opționale și se combină. */
export interface BuffEffect {
  /** Multiplicator de daune (1.3 = +30%). */
  damageMult?: number;
  /** Armură în plus. */
  armor?: number;
  /** Multiplicator al vitezei de atac (1.5 = atacă cu 50% mai repede). */
  attackSpeed?: number;
  /** Multiplicator al daunelor primite (0.5 = primește jumătate). */
  damageTaken?: number;
}

export interface HeroAura extends BuffEffect {
  name: string;
  radius: number;
  description: string;
}

/**
 * O abilitate a eroului:
 * - `buff`: aliații din jurul eroului (sau doar eroul) primesc un efect pentru câteva secunde;
 * - `nova`: daune tuturor inamicilor din jurul eroului;
 * - `volley`: daune inamicilor dintr-un cerc, pe grupul cel mai mare de inamici aflat în raza `range`;
 * - `heal`: vindecă aliații din jur (o parte din viața maximă).
 */
export type HeroAbility = {
  name: string;
  description: string;
  cooldown: number;
  radius: number;
  /** Culoarea efectului de pe hartă. */
  color: number;
} & (
  | { type: 'buff'; duration: number; selfOnly?: boolean; effect: BuffEffect; minEnemies: number; whenHurt?: number }
  | { type: 'nova'; damage: number; minEnemies: number }
  | { type: 'volley'; damage: number; range: number; minEnemies: number }
  | { type: 'heal'; fraction: number; minMissing: number }
);

export interface HeroDef {
  /** Numele eroului (de exemplu „Julius Caesar”). */
  name: string;
  title: string;
  stats: UnitStats;
  aura: HeroAura;
  abilities: [HeroAbility, HeroAbility];
}

export const HERO = {
  cost: 450,
  /**
   * Cât se așteaptă după moartea eroului se poate plăti ca să iasă imediat: prețul obișnuit plus atâta aur pentru fiecare
   * secundă rămasă (vezi heroPrice). Un erou de nivel 10 abia căzut (95 s) costă 1.400 în loc de 450.
   */
  revivePerSecond: 10,
  bounty: 150,
  /** Prima folosire a fiecărei abilități, la atâtea secunde după ce eroul iese din castel. */
  firstCast: 3,
  /** Eroul își reface singur viața, încet (viață pe secundă, la nivelul 1; crește cu viața maximă). */
  regen: 4,
  /** Daunele eroilor împotriva clădirilor: cât cavaleria (mașinile de asediu rămân mai bune). */
  buildingMult: 3,
};

/**
 * Nivelele eroului (fără limită). Eroul primește experiență când el dă lovitura de grație (atac sau abilitate):
 * cât aur ar aduce victima (unitate, erou, turn sau castel). Primește și o mică parte (`allyXpShare`) din ce ucide
 * restul armatei lui aproape de el (`allyXpRange`). Nivelul e al jucătorului: rămâne și după ce eroul moare,
 * iar eroul cumpărat din nou vine cu nivelul la care a ajuns. Cu fiecare nivel crește viața, daunele, puterea
 * abilităților și a aurei, dar și timpul de așteptare după moarte.
 */
export const HERO_LEVELS = {
  /** Experiența pentru nivelul 2; fiecare nivel următor cere cu `xpStep` mai mult. */
  xpFirst: 30,
  xpStep: 15,
  /**
   * Cât din experiența unei victime primește eroul când o ucide altcineva din armata lui: soldați, turnuri, castel,
   * Castle Wrath (0.1 = 10%). În raza de mai jos armata ucide de vreo 3 ori mai mult decât eroul, deci la 10% eroul
   * strânge cam trei sferturi din experiență singur și un sfert de la armată.
   */
  allyXpShare: 0.1,
  /**
   * Cât de departe de erou poate muri victima ca să primească partea de mai sus (până la marginea ei). Puțin peste cât
   * bat arcașii, turnurile și castelul: se pune lupta din jurul lui, nu cele din restul hărții.
   */
  allyXpRange: 200,
  /** +8% viață maximă și +8% daune pe nivel (față de nivelul 1). */
  hpPerLevel: 0.08,
  damagePerLevel: 0.08,
  /** +10% putere a abilităților și a aurei pe nivel. */
  powerPerLevel: 0.1,
  /** Cel mai mic multiplicator al daunelor primite pe care îl poate da o abilitate sau aura (0.2 = -80%). */
  minDamageTaken: 0.2,
  /** Așteptarea după moartea eroului, până poate fi cumpărat din nou: respawnBase + respawnPerLevel × nivel secunde. */
  respawnBase: 45,
  respawnPerLevel: 5,
};

/** Experiența de care e nevoie pentru a trece de la nivelul `level` la următorul. */
export function heroXpToNext(level: number): number {
  return HERO_LEVELS.xpFirst + HERO_LEVELS.xpStep * (level - 1);
}

/** Multiplicatorul vieții maxime a eroului la nivelul dat. */
export function heroHpFactor(level: number): number {
  return 1 + HERO_LEVELS.hpPerLevel * (level - 1);
}

/** Multiplicatorul daunelor eroului la nivelul dat. */
export function heroDamageFactor(level: number): number {
  return 1 + HERO_LEVELS.damagePerLevel * (level - 1);
}

/** Puterea abilităților și a aurei la nivelul dat (1 = cum sunt descrise). */
export function heroPower(level: number): number {
  return 1 + HERO_LEVELS.powerPerLevel * (level - 1);
}

/** Prețul eroului când mai sunt `wait` secunde de așteptare (0 = prețul obișnuit); fiecare secundă începută se plătește. */
export function heroPrice(wait: number): number {
  return HERO.cost + HERO.revivePerSecond * Math.ceil(wait);
}

/** Secundele de așteptare după ce eroul de nivelul dat moare. */
export function heroRespawnTime(level: number): number {
  return HERO_LEVELS.respawnBase + HERO_LEVELS.respawnPerLevel * level;
}

/**
 * Un efect (abilitate sau aură) întărit cu puterea `power`: bonusurile cresc proporțional
 * (+30% daune devine +30% × power), iar reducerea daunelor primite se înmulțește, dar nu trece de minDamageTaken.
 */
export function scaleEffect<T extends BuffEffect>(e: T, power: number): T {
  if (power === 1) return e;
  const out: T = { ...e };
  if (e.damageMult !== undefined) out.damageMult = 1 + (e.damageMult - 1) * power;
  if (e.armor !== undefined) out.armor = e.armor * power;
  if (e.attackSpeed !== undefined) out.attackSpeed = 1 + (e.attackSpeed - 1) * power;
  if (e.damageTaken !== undefined) out.damageTaken = Math.max(HERO_LEVELS.minDamageTaken, Math.min(e.damageTaken, e.damageTaken ** power));
  return out;
}

type HeroStatsBase = Pick<UnitStats, 'name' | 'model' | 'unitClass' | 'hp' | 'damage' | 'armor' | 'attackCooldown' | 'speed'>;
/** Eroul e desenat mai mare decât un soldat obișnuit, deci are și raza mai mare. */
const RADIUS: Record<UnitModel, number> = { infantry: 6.5, archer: 6, priest: 6, rider: 9, brute: 8, catapult: 9 };
const hero = (s: HeroStatsBase): UnitStats => ({
  ...s,
  kind: 'hero',
  range: 7,
  radius: RADIUS[s.model],
  bounty: HERO.bounty,
  buildingMult: HERO.buildingMult,
});

export const HEROES: Record<CivId, HeroDef> = {
  romani: {
    name: 'Julius Caesar',
    title: 'Dictator of Rome',
    stats: hero({ name: 'Julius Caesar', model: 'rider', unitClass: 'cavalry', hp: 2100, damage: 38, armor: 7, attackCooldown: 1.0, speed: 70 }),
    aura: { name: 'Discipline', radius: 110, armor: 2, description: '+2 armor for nearby allies' },
    abilities: [
      {
        name: 'Testudo',
        description: 'Nearby allies take 50% less damage for 6 s',
        type: 'buff',
        cooldown: 22,
        radius: 120,
        duration: 6,
        effect: { damageTaken: 0.5 },
        minEnemies: 6,
        color: 0xd9dde4,
      },
      {
        name: 'Veni, Vidi, Vici',
        description: 'Nearby allies deal 30% more damage for 8 s',
        type: 'buff',
        cooldown: 28,
        radius: 130,
        duration: 8,
        effect: { damageMult: 1.3 },
        minEnemies: 4,
        color: 0xff5a4a,
      },
    ],
  },
  daci: {
    name: 'Decebalus',
    title: 'King of Dacia',
    stats: hero({ name: 'Decebalus', model: 'infantry', unitClass: 'infantry', hp: 2000, damage: 52, armor: 5, attackCooldown: 1.0, speed: 62 }),
    aura: { name: 'Wolf Banner', radius: 110, damageMult: 1.15, description: '+15% damage for nearby allies' },
    abilities: [
      {
        name: 'Falx Sweep',
        description: 'Slashes every enemy around Decebalus for 140 damage',
        type: 'nova',
        cooldown: 12,
        radius: 55,
        damage: 140,
        minEnemies: 3,
        color: 0x6ab8ff,
      },
      {
        name: "Sarmizegetusa's Call",
        description: 'Heals nearby allies for 35% of their health',
        type: 'heal',
        cooldown: 25,
        radius: 120,
        fraction: 0.35,
        minMissing: 700,
        color: 0x7dff9a,
      },
    ],
  },
  egipteni: {
    name: 'Ramesses II',
    title: 'Pharaoh of Egypt',
    stats: hero({ name: 'Ramesses II', model: 'rider', unitClass: 'cavalry', hp: 1900, damage: 40, armor: 5, attackCooldown: 0.9, speed: 75 }),
    aura: { name: "Sun's Favor", radius: 110, attackSpeed: 1.15, description: 'Nearby allies attack 15% faster' },
    abilities: [
      {
        name: 'Rain of Arrows',
        description: 'A storm of arrows hits a group of enemies up to 260 away for 110 damage',
        type: 'volley',
        cooldown: 14,
        radius: 60,
        range: 260,
        damage: 110,
        minEnemies: 4,
        color: 0xffd24a,
      },
      {
        name: 'Wrath of Ra',
        description: 'Burns every enemy around Ramesses for 170 damage',
        type: 'nova',
        cooldown: 24,
        radius: 75,
        damage: 170,
        minEnemies: 5,
        color: 0xff8c1a,
      },
    ],
  },
  vikingi: {
    name: 'Ragnar Lothbrok',
    title: 'Sea King of the North',
    stats: hero({ name: 'Ragnar Lothbrok', model: 'brute', unitClass: 'infantry', hp: 2400, damage: 46, armor: 5, attackCooldown: 0.95, speed: 58 }),
    aura: { name: 'Battle Cry', radius: 110, damageMult: 1.15, description: '+15% damage for nearby allies' },
    abilities: [
      {
        name: 'Berserkergang',
        description: 'Ragnar and nearby allies attack 50% faster for 6 s',
        type: 'buff',
        cooldown: 22,
        radius: 120,
        duration: 6,
        effect: { attackSpeed: 1.5 },
        minEnemies: 4,
        color: 0xc86bff,
      },
      {
        name: 'Shield Wall',
        description: 'Ragnar takes 60% less damage for 6 s',
        type: 'buff',
        cooldown: 20,
        radius: 0,
        duration: 6,
        selfOnly: true,
        effect: { damageTaken: 0.4 },
        minEnemies: 99,
        whenHurt: 0.6,
        color: 0xb0b8c8,
      },
    ],
  },
  atlanti: {
    name: 'Atlas',
    title: 'TEST ONLY: holds up the sky',
    stats: hero({ name: 'Atlas', model: 'brute', unitClass: 'infantry', hp: 6000, damage: 120, armor: 12, attackCooldown: 0.7, speed: 80 }),
    aura: { name: 'Tidal Might', radius: 130, damageMult: 1.3, armor: 3, description: '+30% damage and +3 armor for nearby allies' },
    abilities: [
      {
        name: 'Tidal Wave',
        description: 'Crushes every enemy around Atlas for 400 damage',
        type: 'nova',
        cooldown: 10,
        radius: 90,
        damage: 400,
        minEnemies: 3,
        color: 0x17c0c0,
      },
      {
        name: 'Deep Spring',
        description: 'Heals nearby allies for 50% of their health',
        type: 'heal',
        cooldown: 20,
        radius: 140,
        fraction: 0.5,
        minMissing: 600,
        color: 0x7dfff0,
      },
    ],
  },
};
