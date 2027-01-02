import { HEROES, type HeroDef } from './heroes';
import { Rng } from './rng';
import type { Specialty } from './specialties';

export type CivId = 'romani' | 'daci' | 'egipteni' | 'vikingi' | 'atlanti';

/**
 * Tipurile de unități. melee, ranged și priest (preotul) apar de la început; heavy se deblochează la Tier 2,
 * siege (mașini de asediu) la Tier 3. hero și hero2 sunt cei doi eroi ai imperiului, cumpărați separat (vezi heroes.ts).
 */
export type UnitKind = 'melee' | 'ranged' | 'priest' | 'heavy' | 'siege' | 'hero' | 'hero2';
export const UNIT_KINDS: UnitKind[] = ['melee', 'ranged', 'priest', 'heavy', 'siege', 'hero', 'hero2'];
/** Cei doi eroi ai fiecărui imperiu: primul (HERO_KINDS[0]) și al doilea. Indicele lor e „eroul” din comenzi și evenimente. */
export const HERO_KINDS = ['hero', 'hero2'] as const;
export type HeroKind = (typeof HERO_KINDS)[number];
/** 0 sau 1: care dintre cei doi eroi ai imperiului. */
export type HeroIndex = 0 | 1;
export const HERO_INDEXES: HeroIndex[] = [0, 1];
export function isHeroKind(kind: UnitKind): kind is HeroKind {
  return kind === 'hero' || kind === 'hero2';
}
export function heroIndexOf(kind: HeroKind): HeroIndex {
  return kind === 'hero' ? 0 : 1;
}
/** Unitățile care vin cu valurile (fără eroi). */
export type WaveKind = Exclude<UnitKind, HeroKind>;
export const WAVE_KINDS: WaveKind[] = ['melee', 'ranged', 'priest', 'heavy', 'siege'];

/** Ce model 3D folosește unitatea (doar pentru grafică). */
export type UnitModel = 'infantry' | 'archer' | 'priest' | 'rider' | 'brute' | 'catapult';

/**
 * Clasa unității, pentru sistemul de counter-e (cine bate pe cine, vezi counters.ts).
 * Deocamdată e simplu; mai târziu vom avea și tipuri de armură (light / heavy) și sulițași / spadasini.
 */
export type UnitClass = 'infantry' | 'archer' | 'priest' | 'cavalry' | 'siege';

/**
 * Vraja unui preot, alta la fiecare imperiu, după ce făceau preoții lui în istorie (sursele sunt în README):
 * - `heal`: reface `amount` viață celor mai răniți aliați din jur (cel mult `targets` deodată); preotul nu atacă;
 * - `chain`: fulger care lovește ținta și sare la încă `jumps` inamici, fiecare la cel mult `jumpRange` de cel
 *   dinainte; la fiecare săritură daunele se înmulțesc cu `falloff`;
 * - `area`: grindină peste ținta aleasă și inamicii din jurul ei, până la `radius` (cel mult `targets` în total).
 */
export type PriestSpell = { name: string } & (
  | { type: 'heal'; amount: number; radius: number; targets: number }
  | { type: 'chain'; jumps: number; jumpRange: number; falloff: number }
  | { type: 'area'; radius: number; targets: number }
);

export interface UnitStats {
  name: string;
  kind: UnitKind;
  model: UnitModel;
  unitClass: UnitClass;
  hp: number;
  damage: number;
  armor: number;
  /** Secunde între două atacuri. */
  attackCooldown: number;
  /** Raza de atac (de la marginea unității la marginea țintei). */
  range: number;
  /** Viteza de deplasare (unități de lume pe secundă). */
  speed: number;
  radius: number;
  /** Aurul primit de cel care o ucide. */
  bounty: number;
  /** Multiplicator de daune împotriva clădirilor (mașinile de asediu au mult mai mult). */
  buildingMult?: number;
  /** Doar pentru preoți: vraja lor, în locul atacului obișnuit. */
  spell?: PriestSpell;
}

export interface CivDef {
  id: CivId;
  name: string;
  color: number;
  css: string;
  /** Ce are aparte armata lui, pe scurt (rândul gri de pe cardul din meniu). */
  bonus: string;
  units: Record<UnitKind, UnitStats>;
  /** Cei doi eroi ai imperiului (statisticile lor sunt și în `units.hero` și `units.hero2`). */
  heroes: [HeroDef, HeroDef];
  /** Ce primește în plus, doar el, de la un upgrade de la castel (vezi specialties.ts); civilizația de test nu are. */
  specialty?: Specialty;
  /** Civilizație doar pentru testare: jucătorul o poate alege, dar calculatorul niciodată. */
  testOnly?: boolean;
}

/** Unitățile care stau în spate și ating ținta de la distanță: cu proiectile sau, preoții, cu vraja lor. */
export function isRangedKind(kind: UnitKind): boolean {
  return kind === 'ranged' || kind === 'siege' || kind === 'priest';
}

/** De la ce rază de atac un erou luptă de la distanță (corp la corp au 6–7, cei care trag au peste 100). */
const HERO_RANGED_FROM = 50;

/** Ca isRangedKind, dar și pentru eroi: unii lovesc de aproape, alții trag de departe (vezi heroes.ts). */
export function isRangedUnit(u: { kind: UnitKind; stats: UnitStats }): boolean {
  return isHeroKind(u.kind) ? u.stats.range >= HERO_RANGED_FROM : isRangedKind(u.kind);
}

/** Ce face vraja unui preot, pentru jucător (în meniu și în magazin), cu cifrele de mai jos. */
export function describeSpell(priest: UnitStats): string {
  const { spell, damage, attackCooldown } = priest;
  if (!spell) return '';
  // Spațiu care nu se rupe între cifră și „s”, ca „5 s” să rămână pe același rând.
  const every = `Every ${attackCooldown}\u00a0s, `;
  switch (spell.type) {
    case 'heal':
      return `${every}heals ${spell.targets === 1 ? 'your most wounded soldier nearby for' : `up to ${spell.targets} of your wounded soldiers nearby, each for`} ${spell.amount} health. Does not attack`;
    case 'chain':
      return `${every}lightning strikes an enemy for ${damage} damage, then jumps to ${spell.jumps} more enemies nearby, ${Math.round((1 - spell.falloff) * 100)}% weaker each time`;
    case 'area':
      return `${every}hits up to ${spell.targets} enemies standing close together, each for ${damage} damage`;
  }
}

/** Raza fiecărui model (pentru coliziuni), la scara hărții: un om are cam 15 unități înălțime. */
const R = { infantry: 4, archer: 3.5, priest: 3.5, rider: 5.5, brute: 5, catapult: 6.5 } as const;

/** Clasa fiecărui model: călăreții (și carele) sunt cavalerie, Huscarl-ul e infanterie grea. */
const CLASS_OF: Record<UnitModel, UnitClass> = {
  infantry: 'infantry',
  archer: 'archer',
  priest: 'priest',
  rider: 'cavalry',
  brute: 'infantry',
  catapult: 'siege',
};

/**
 * Vitezele de deplasare, cât mai aproape de realitate: depind de cât de grea e echiparea.
 * Pedestrașii cu armură grea (legionarii cu lorica și scutum, huscarlii cu zale) sunt cei mai lenți,
 * luptătorii fără armură și arcașii merg mai repede, cavaleria ușoară e cea mai rapidă,
 * iar mașinile de asediu (trase de oameni sau de boi) se târăsc.
 */
const SPEED = {
  heavyInfantry: 48,
  infantry: 54,
  lightInfantry: 60,
  archer: 58,
  skirmisher: 60,
  cavalry: 85,
  chariot: 90,
  lightCavalry: 95,
  heavySiege: 28,
  siege: 30,
} as const;

type Base = Omit<UnitStats, 'kind' | 'radius' | 'bounty' | 'unitClass'>;
const melee = (s: Base): UnitStats => ({ ...s, kind: 'melee', unitClass: CLASS_OF[s.model], radius: R[s.model], bounty: 5 });
const ranged = (s: Base): UnitStats => ({ ...s, kind: 'ranged', unitClass: CLASS_OF[s.model], radius: R[s.model], bounty: 6 });
const heavy = (s: Base): UnitStats => ({ ...s, kind: 'heavy', unitClass: CLASS_OF[s.model], radius: R[s.model], bounty: 12 });
/**
 * Preot: `damage` e lovitura vrăjii (0 la cei care vindecă), iar `range` cât de departe stă de inamici.
 * Merge în pas cu pedestrașii imperiului lui, ca să fie lângă ei când începe lupta.
 * Puterea vrăjilor ține imperiile în echilibru: dacii, cu cei mai tari soldați, vindecă cel mai puțin, iar fulgerul
 * romanilor lovește cel mai tare. Dacă o schimbi, rulează tests/balance.ts cu câteva sute de meciuri.
 */
const priest = (s: Omit<Base, 'model'> & { spell: PriestSpell }): UnitStats => ({
  ...s,
  kind: 'priest',
  model: 'priest',
  unitClass: CLASS_OF.priest,
  radius: R.priest,
  bounty: 6,
});
/** Mașină de asediu: lentă, rază mare, foarte puternică împotriva castelelor. */
const siege = (name: string, extra: Partial<Base> = {}): UnitStats => ({
  name,
  kind: 'siege',
  model: 'catapult',
  unitClass: 'siege',
  hp: 260,
  damage: 40,
  armor: 2,
  attackCooldown: 3.5,
  range: 270,
  speed: SPEED.siege,
  buildingMult: 5,
  ...extra,
  radius: R.catapult,
  bounty: 15,
});

/** Ce scriem pentru fiecare civilizație; eroii se adaugă automat, din heroes.ts. */
type CivInput = Omit<CivDef, 'units' | 'heroes'> & { units: Record<WaveKind, UnitStats> };

const CIV_INPUTS: CivInput[] = [
  {
    id: 'romani',
    name: 'Romans',
    color: 0xc0392b,
    css: '#c0392b',
    bonus: 'Shield-armored infantry that holds the line',
    // Sub scuturile mari (scutum), lipite unul de altul în testudo, legiunea înainta sub ploaia de săgeți.
    specialty: { type: 'arrowGuard', name: 'Great Shields', perLevel: 0.12 },
    units: {
      melee: melee({ name: 'Legionary', model: 'infantry', hp: 230, damage: 12, armor: 5, attackCooldown: 1.0, range: 6, speed: SPEED.heavyInfantry }),
      ranged: ranged({ name: 'Sagittarius', model: 'archer', hp: 130, damage: 15, armor: 1, attackCooldown: 1.3, range: 150, speed: SPEED.archer }),
      // Haruspicii etrusci însoțeau armata romană și tălmăceau fulgerele, semnele lui Jupiter.
      priest: priest({
        name: 'Haruspex',
        hp: 130,
        damage: 15,
        armor: 1,
        attackCooldown: 5,
        range: 140,
        speed: SPEED.heavyInfantry,
        spell: { type: 'chain', name: "Jupiter's Lightning", jumps: 2, jumpRange: 60, falloff: 0.7 },
      }),
      heavy: heavy({ name: 'Equites', model: 'rider', hp: 420, damage: 24, armor: 4, attackCooldown: 1.1, range: 6, speed: SPEED.cavalry }),
      siege: siege('Onager', { speed: SPEED.heavySiege }),
    },
  },
  {
    id: 'daci',
    name: 'Dacians',
    color: 0x2e86de,
    css: '#2e86de',
    bonus: 'Falx warriors that hit hard up close',
    // Burebista a fost primul rege care a unit triburile geto-dace: împreună erau puternice, dezbinate nu.
    specialty: { type: 'unity', name: 'United Tribes', perLevel: 0.1 },
    units: {
      melee: melee({ name: 'Falx Warrior', model: 'infantry', hp: 215, damage: 27, armor: 1, attackCooldown: 1.0, range: 6, speed: SPEED.lightInfantry }),
      ranged: ranged({ name: 'Dacian Archer', model: 'archer', hp: 130, damage: 16, armor: 0, attackCooldown: 1.3, range: 150, speed: SPEED.archer }),
      // Vindecătorii lui Zalmoxis lecuiau cu leacuri din plante și descântece (Platon, „Charmides”).
      priest: priest({
        name: 'Priest of Zalmoxis',
        hp: 130,
        damage: 0,
        armor: 0,
        attackCooldown: 5,
        range: 110,
        speed: SPEED.lightInfantry,
        spell: { type: 'heal', name: 'Healing Charm', amount: 16, radius: 130, targets: 1 },
      }),
      heavy: heavy({ name: 'Dacian Rider', model: 'rider', hp: 380, damage: 30, armor: 2, attackCooldown: 1.1, range: 6, speed: SPEED.lightCavalry }),
      siege: siege('Wolf Catapult'),
    },
  },
  {
    id: 'egipteni',
    name: 'Egyptians',
    color: 0xe1b12c,
    css: '#e1b12c',
    bonus: 'Archers with the longest range',
    // Faraonul își răsplătea ostașii cu „aurul vitejiei” pentru dușmanii uciși (așa povestește Ahmose, fiul lui Ebana).
    specialty: { type: 'killGold', name: 'Gold of Valor', perLevel: 0.2 },
    units: {
      melee: melee({ name: 'Khopesh Warrior', model: 'infantry', hp: 220, damage: 18, armor: 2, attackCooldown: 1.0, range: 6, speed: SPEED.infantry }),
      ranged: ranged({ name: 'Egyptian Archer', model: 'archer', hp: 125, damage: 13, armor: 0, attackCooldown: 1.3, range: 170, speed: SPEED.archer }),
      // Preoții zeiței Sekhmet erau medicii Egiptului: papirusurile medicale îi numesc printre vindecători.
      priest: priest({
        name: 'Priest of Sekhmet',
        hp: 125,
        damage: 0,
        armor: 0,
        attackCooldown: 5,
        range: 110,
        speed: SPEED.infantry,
        spell: { type: 'heal', name: "Sekhmet's Mercy", amount: 9, radius: 130, targets: 4 },
      }),
      heavy: heavy({ name: 'War Chariot', model: 'rider', hp: 400, damage: 24, armor: 3, attackCooldown: 1.0, range: 6, speed: SPEED.chariot }),
      siege: siege('Sun Catapult', { range: 290 }),
    },
  },
  {
    id: 'vikingi',
    name: 'Vikings',
    color: 0x9b59b6,
    css: '#9b59b6',
    bonus: 'Tough berserkers that strike fast',
    // Raidurile vikinge trăiau din pradă: în 845, la Paris, regele francilor a scăpat de ei cu 7.000 de livre.
    specialty: { type: 'plunder', name: 'Plunder', perLevel: 0.02 },
    units: {
      melee: melee({ name: 'Berserker', model: 'infantry', hp: 300, damage: 19, armor: 1, attackCooldown: 0.88, range: 6, speed: SPEED.lightInfantry }),
      ranged: ranged({ name: 'Spear Thrower', model: 'archer', hp: 150, damage: 17, armor: 1, attackCooldown: 1.4, range: 135, speed: SPEED.skirmisher }),
      // Sagele povestesc cum jertfa jarlului Haakon a adus o furtună cu grindină peste dușmani, la Hjörungavágr.
      priest: priest({
        name: 'Gothi',
        hp: 150,
        damage: 8,
        armor: 1,
        attackCooldown: 5,
        range: 120,
        speed: SPEED.lightInfantry,
        spell: { type: 'area', name: 'Hailstorm', radius: 30, targets: 4 },
      }),
      heavy: heavy({ name: 'Huscarl', model: 'brute', hp: 520, damage: 28, armor: 4, attackCooldown: 1.2, range: 6, speed: SPEED.heavyInfantry }),
      siege: siege('Stone Thrower'),
    },
  },
];

/**
 * Civilizație de TEST, intenționat mult prea puternică, ca un meci să se termine în câteva minute.
 * Utilă când vrem să verificăm rapid finalul meciului, ecranele de victorie etc.
 */
CIV_INPUTS.push({
  id: 'atlanti',
  name: 'Atlanteans',
  color: 0x17c0c0,
  css: '#17c0c0',
  bonus: 'TEST ONLY: overpowered, wins in about a minute. The computer never plays it.',
  testOnly: true,
  units: {
    melee: melee({ name: 'Titan Guard', model: 'infantry', hp: 900, damage: 45, armor: 8, attackCooldown: 0.7, range: 6, speed: 75 }),
    ranged: ranged({ name: 'Storm Caller', model: 'archer', hp: 450, damage: 35, armor: 4, attackCooldown: 0.9, range: 200, speed: 75 }),
    priest: priest({
      name: 'Oracle of Poseidon',
      hp: 450,
      damage: 40,
      armor: 4,
      attackCooldown: 1.5,
      range: 170,
      speed: 75,
      spell: { type: 'area', name: 'Crashing Wave', radius: 45, targets: 8 },
    }),
    heavy: heavy({ name: 'Leviathan Knight', model: 'rider', hp: 1500, damage: 70, armor: 10, attackCooldown: 0.8, range: 6, speed: 95 }),
    siege: siege('Tide Engine', { hp: 900, damage: 90, range: 300, speed: 50 }),
  },
});

export const CIVS: CivDef[] = CIV_INPUTS.map((c) => {
  const heroes = HEROES[c.id];
  return { ...c, units: { ...c.units, hero: heroes[0].stats, hero2: heroes[1].stats }, heroes };
});

/** Civilizațiile adevărate, pe care le poate primi și calculatorul. */
export const PLAYABLE_CIVS: CivDef[] = CIVS.filter((c) => !c.testOnly);

/**
 * Imperiul fiecărui loc dintr-un meci: cel ales de jucător; calculatoarele și cine n-a ales primesc la întâmplare unul
 * dintre cele nealese. `seed` e sămânța meciului, dar imperiile se amestecă cu alta, făcută din ea: simularea își amestecă
 * stilurile de joc din `seed`, iar cu aceeași sămânță ieșea aceeași ordine (romanii mereu agresivi, dacii mereu defensivi).
 */
export function pickCivs(chosen: (CivId | null)[], seed: number): CivId[] {
  const free = new Rng((seed ^ 0x9e3779b9) >>> 0).shuffle(PLAYABLE_CIVS.map((c) => c.id).filter((id) => !chosen.includes(id)));
  return chosen.map((id) => id ?? free.shift()!);
}

/**
 * Cea mai mare viață a unei unități obișnuite (nu erou) din civilizațiile adevărate. Magazinul nu vinde viață
 * pentru unități, deci e viața de bază a celei mai rezistente (azi Huscarl-ul vikingilor, 520). Castle Wrath ia
 * atâta viață unui erou inamic: scapă orice erou care are în acel moment mai multă viață (eroii au 1900–2400 la
 * nivelul 1, deci moare doar unul deja rănit; nivelurile îi dau viață în plus).
 */
export const MAX_UNIT_HP = Math.max(...PLAYABLE_CIVS.flatMap((c) => WAVE_KINDS.map((k) => c.units[k].hp)));

export const CIV_BY_ID: Record<CivId, CivDef> = Object.fromEntries(CIVS.map((c) => [c.id, c])) as Record<CivId, CivDef>;
