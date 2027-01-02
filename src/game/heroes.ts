// Eroii: câte doi pentru fiecare imperiu, de feluri diferite (unul luptă de aproape, celălalt, de obicei, de departe).
// Se cumpără cu aur, fiecare separat, pleacă din castel pe culoarul ales de jucător și luptă singuri, ca restul armatei;
// pot fi amândoi pe hartă deodată. Fiecare erou are nivelul lui, o aură (mereu activă, ajută aliații din jur) și două
// abilități, pe care le folosește singur când are sens (pe culoare unitățile nu se controlează direct).

import type { CivId, HeroKind, PriestSpell, UnitModel, UnitStats, WaveKind } from './civs';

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
 * - `heal`: vindecă aliații din jur (o parte din viața maximă);
 * - `repair`: repară clădirile jucătorului din jur (castelul, turnurile, barăcile), cu o parte din viața lor maximă.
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
  | { type: 'repair'; fraction: number; minMissing: number }
);

export interface HeroDef {
  /** Numele eroului (de exemplu „Julius Caesar”). */
  name: string;
  /** Numele scurt, pe hartă, în panou și în jurnal („Caesar”). */
  short: string;
  title: string;
  stats: UnitStats;
  aura: HeroAura;
  abilities: [HeroAbility, HeroAbility];
  /**
   * Doar pentru modelele 3D realiste: al doilea erou nu are model propriu în pachetul imperiului, deci e desenat cu modelul
   * unei unități obișnuite a imperiului, mărit (vezi render3d/models/army.ts). Lipsește la eroii cu model propriu.
   */
  lookLike?: WaveKind;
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
 * restul armatei lui aproape de el (`allyXpRange`). Nivelul e al fiecărui erou (`HeroState` din sim.ts): rămâne și după ce eroul moare,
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

type HeroStatsBase = Pick<UnitStats, 'name' | 'model' | 'unitClass' | 'hp' | 'damage' | 'armor' | 'attackCooldown' | 'speed'> & {
  /** Raza de atac; lipsește la cei de corp la corp (7). Peste 50, eroul trage de departe (vezi isRangedUnit). */
  range?: number;
  /** Cei care trag cu vrajă, ca preoții. */
  spell?: PriestSpell;
  /** Cât de tare lovește clădirile, dacă nu ca HERO.buildingMult (eroul mașină de asediu, ca onagrul). */
  buildingMult?: number;
};
/** Eroul e desenat mai mare decât un soldat obișnuit, deci are și raza mai mare. */
const RADIUS: Record<UnitModel, number> = { infantry: 6.5, archer: 6, priest: 6, rider: 9, brute: 8, catapult: 9 };
const hero = (kind: HeroKind, s: HeroStatsBase): UnitStats => ({
  range: 7,
  buildingMult: HERO.buildingMult,
  ...s,
  kind,
  radius: RADIUS[s.model],
  bounty: HERO.bounty,
});

/** Primul erou al fiecărui imperiu: cel cu model propriu, de corp la corp sau călare. */
const FIRST: Record<CivId, HeroDef> = {
  romani: {
    name: 'Julius Caesar',
    short: 'Caesar',
    title: 'Dictator of Rome',
    stats: hero('hero', { name: 'Julius Caesar', model: 'rider', unitClass: 'cavalry', hp: 2100, damage: 38, armor: 7, attackCooldown: 1.0, speed: 70 }),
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
    short: 'Decebalus',
    title: 'King of Dacia',
    stats: hero('hero', { name: 'Decebalus', model: 'infantry', unitClass: 'infantry', hp: 2000, damage: 52, armor: 5, attackCooldown: 1.0, speed: 62 }),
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
    short: 'Ramesses',
    title: 'Pharaoh of Egypt',
    stats: hero('hero', { name: 'Ramesses II', model: 'rider', unitClass: 'cavalry', hp: 1900, damage: 40, armor: 5, attackCooldown: 0.9, speed: 75 }),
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
    short: 'Ragnar',
    title: 'Sea King of the North',
    stats: hero('hero', { name: 'Ragnar Lothbrok', model: 'brute', unitClass: 'infantry', hp: 2400, damage: 46, armor: 5, attackCooldown: 0.95, speed: 58 }),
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
    short: 'Atlas',
    title: 'TEST ONLY: holds up the sky',
    stats: hero('hero', { name: 'Atlas', model: 'brute', unitClass: 'infantry', hp: 6000, damage: 120, armor: 12, attackCooldown: 0.7, speed: 80 }),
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

/**
 * Al doilea erou al fiecărui imperiu, de alt fel decât primul: mașină de asediu, călăreț, vrăjitor sau aruncător. E
 * desenat cu modelul unei unități a imperiului (`lookLike`), mărit.
 */
const SECOND: Record<CivId, HeroDef> = {
  romani: {
    // Marcus Vitruvius Pollio, arhitect și inginer militar: sub Cezar a avut grijă de baliste și scorpioni.
    name: 'Vitruvius',
    short: 'Vitruvius',
    title: 'Engineer of Caesar',
    stats: hero('hero2', {
      name: 'Vitruvius',
      model: 'catapult',
      unitClass: 'siege',
      hp: 1400,
      damage: 85,
      armor: 4,
      attackCooldown: 3.0,
      range: 280,
      speed: 34,
      buildingMult: 5,
    }),
    aura: { name: 'Siege Drill', radius: 110, attackSpeed: 1.15, description: 'Nearby allies attack 15% faster' },
    abilities: [
      {
        name: 'Scorpio Volley',
        description: 'Heavy bolts hit a group of enemies up to 320 away for 120 damage',
        type: 'volley',
        cooldown: 14,
        radius: 60,
        range: 320,
        damage: 120,
        minEnemies: 3,
        color: 0xd9b36c,
      },
      {
        name: 'Field Repairs',
        description: 'Repairs your castle, towers and barracks nearby by 15% of their health',
        type: 'repair',
        cooldown: 20,
        radius: 170,
        fraction: 0.15,
        minMissing: 300,
        color: 0x9fd7ff,
      },
    ],
    lookLike: 'siege',
  },
  daci: {
    // Primul rege care a unit triburile dacilor și geților, cu un secol și jumătate înaintea lui Decebal.
    name: 'Burebista',
    short: 'Burebista',
    title: 'Unifier of the Dacians',
    stats: hero('hero2', { name: 'Burebista', model: 'rider', unitClass: 'cavalry', hp: 2000, damage: 40, armor: 4, attackCooldown: 1.0, speed: 90 }),
    aura: { name: 'Union of Tribes', radius: 110, armor: 1, damageMult: 1.1, description: '+1 armor and +10% damage for nearby allies' },
    abilities: [
      {
        name: 'Thundering Charge',
        description: 'Tramples every enemy around Burebista for 130 damage',
        type: 'nova',
        cooldown: 14,
        radius: 60,
        damage: 130,
        minEnemies: 3,
        color: 0xe0a050,
      },
      {
        name: 'Call to Arms',
        description: 'Nearby allies attack 40% faster for 6 s',
        type: 'buff',
        cooldown: 24,
        radius: 120,
        duration: 6,
        effect: { attackSpeed: 1.4 },
        minEnemies: 4,
        color: 0xffb347,
      },
    ],
    lookLike: 'heavy',
  },
  egipteni: {
    // Sfetnicul faraonului Djoser, arhitectul primei piramide; mai târziu egiptenii l-au cinstit ca zeu al vindecării.
    name: 'Imhotep',
    short: 'Imhotep',
    title: 'Architect and Healer',
    stats: hero('hero2', {
      name: 'Imhotep',
      model: 'priest',
      unitClass: 'priest',
      hp: 1500,
      damage: 45,
      armor: 3,
      attackCooldown: 1.6,
      range: 150,
      speed: 56,
      spell: { name: 'Sun Bolt', type: 'chain', jumps: 2, jumpRange: 60, falloff: 0.7 },
    }),
    aura: { name: "Ptah's Blessing", radius: 110, damageTaken: 0.9, description: 'Nearby allies take 10% less damage' },
    abilities: [
      {
        name: 'Healing Rites',
        description: 'Heals nearby allies for 30% of their health',
        type: 'heal',
        cooldown: 22,
        radius: 130,
        fraction: 0.3,
        minMissing: 600,
        color: 0x7dff9a,
      },
      {
        name: 'Breath of Sekhmet',
        description: 'Fire hits a group of enemies up to 280 away for 120 damage',
        type: 'volley',
        cooldown: 16,
        radius: 60,
        range: 280,
        damage: 120,
        minEnemies: 4,
        color: 0xff6a2a,
      },
    ],
    lookLike: 'priest',
  },
  vikingi: {
    // Fiul lui Ragnar din saga, care a condus Marea Armată Păgână în Anglia.
    name: 'Ivar the Boneless',
    short: 'Ivar',
    title: 'Son of Ragnar',
    stats: hero('hero2', {
      name: 'Ivar the Boneless',
      model: 'archer',
      unitClass: 'archer',
      hp: 1600,
      damage: 42,
      armor: 3,
      attackCooldown: 1.2,
      range: 160,
      speed: 62,
    }),
    aura: { name: 'Cold Cunning', radius: 110, attackSpeed: 1.15, description: 'Nearby allies attack 15% faster' },
    abilities: [
      {
        name: 'Spear Storm',
        description: 'A storm of spears hits a group of enemies up to 280 away for 115 damage',
        type: 'volley',
        cooldown: 14,
        radius: 60,
        range: 280,
        damage: 115,
        minEnemies: 4,
        color: 0xb0c4de,
      },
      {
        name: 'Great Heathen Army',
        description: 'Nearby allies deal 30% more damage for 8 s',
        type: 'buff',
        cooldown: 26,
        radius: 130,
        duration: 8,
        effect: { damageMult: 1.3 },
        minEnemies: 4,
        color: 0xe34b4b,
      },
    ],
    lookLike: 'ranged',
  },
  atlanti: {
    name: 'Triton',
    short: 'Triton',
    title: 'TEST ONLY: herald of the sea',
    stats: hero('hero2', { name: 'Triton', model: 'archer', unitClass: 'archer', hp: 4000, damage: 90, armor: 8, attackCooldown: 0.8, range: 200, speed: 80 }),
    aura: { name: 'Sea Spray', radius: 130, attackSpeed: 1.3, description: 'Nearby allies attack 30% faster' },
    abilities: [
      {
        name: 'Trident Rain',
        description: 'Tridents hit a group of enemies up to 320 away for 300 damage',
        type: 'volley',
        cooldown: 10,
        radius: 70,
        range: 320,
        damage: 300,
        minEnemies: 3,
        color: 0x17c0c0,
      },
      {
        name: 'Coral Walls',
        description: 'Repairs your castle, towers and barracks nearby by 30% of their health',
        type: 'repair',
        cooldown: 15,
        radius: 200,
        fraction: 0.3,
        minMissing: 200,
        color: 0x7dfff0,
      },
    ],
    lookLike: 'ranged',
  },
};

/** Cei doi eroi ai fiecărui imperiu: [primul, al doilea] (indicele e cel din comenzi și evenimente). */
export const HEROES: Record<CivId, [HeroDef, HeroDef]> = Object.fromEntries(
  (Object.keys(FIRST) as CivId[]).map((id) => [id, [FIRST[id], SECOND[id]]]),
) as Record<CivId, [HeroDef, HeroDef]>;
