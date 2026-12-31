import { AiPlayer, PERSONALITIES, type Personality } from './ai';
import { BARRACKS, BASE, BUILDING_DAMAGE_BY_CLASS, CASTLE, CASTLE_WRATH, FIRST_WAVE_DELAY, LANE_WIDTH, MONUMENT, PROJECTILE_SPEED, REINFORCEMENTS, TOWER, WAVE_INTERVAL, WORLD_SIZE, waveComposition, type WaveComposition } from './config';
import { CIV_BY_ID, MAX_UNIT_HP, PLAYABLE_CIVS, isRangedKind, type CivDef, type CivId, type PriestSpell, type UnitClass, type UnitKind, type UnitStats } from './civs';
import { counterMultiplier } from './counters';
import {
  HERO,
  HERO_LEVELS,
  heroDamageFactor,
  heroHpFactor,
  heroPower,
  heroRespawnTime,
  heroXpToNext,
  scaleEffect,
  type BuffEffect,
  type HeroAbility,
  type HeroAura,
} from './heroes';
import { FORMATIONS, FORMATION_EVENT, formationGold, formationRanks, type FormationId, type FormationPick, type Rank } from './formations';
import {
  ECONOMY,
  EFFECTS,
  UPGRADE_BY_ID,
  emptyBarracksLevels,
  emptyCastleLevels,
  isBarracksUpgrade,
  levyCount,
  type BarracksLevels,
  type CastleLevels,
  type UpgradeId,
} from './economy';
import { armyDamageBonus, arrowDamageTaken, killGoldBonus, plunderRate } from './specialties';
import {
  CASTLE_POS,
  CENTER_NODE,
  LANE_EDGES,
  NODES,
  baseGates,
  clampToWalkable,
  dist,
  distToSegment,
  laneRoute,
  onWalkableGround,
  pathLength,
  ringRoute,
  shortestPath,
  type GateLayout,
  type Vec,
} from './map';
import { Rng } from './rng';
import { SpatialGrid } from './spatial';

// Simularea jocului, fără nicio legătură cu grafica. Partea 3D (Three.js) doar desenează starea de aici,
// așa că logica poate fi testată și rulată mai repede decât timpul real.

/** O clădire: castelul, un turn de apărare sau o baracă. Castelul și turnurile trag singure în inamicii din rază. */
export interface Building {
  isBuilding: true;
  type: 'castle' | 'tower' | 'barracks';
  owner: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  armor: number;
  radius: number;
  alive: boolean;
  cooldown: number;
}

export interface Castle extends Building {
  type: 'castle';
}

/** Un turn de apărare, care păzește una din porțile cetății. */
export interface Tower extends Building {
  type: 'tower';
  /** Indicele porții pe care o păzește (în `PlayerState.gates`). */
  gate: number;
}

/** O baracă: din ea ies valurile de pe culoarul ei. Distrusă, ele vin mai rar, din castel, până când e reclădită. */
export interface Barracks extends Building {
  type: 'barracks';
  /** Indicele porții în care stă, între cele două turnuri (în `PlayerState.gates`). */
  gate: number;
  /** Baza spre care duce culoarul ei (una din laneTargets). */
  lane: number;
  /** Upgrade-urile cumpărate la ea, doar pentru culoarul ei. Se păstrează și dacă e distrusă și reclădită. */
  levels: BarracksLevels;
  /** Momentul (timpul jocului) în care se termină reclădirea; null cât nu se reclădește. */
  rebuiltAt: number | null;
  /** Câte valuri la rând n-au mai plecat pe culoarul ei, cât a fost distrusă (vezi BARRACKS.ruinedWaveEvery). */
  wavesMissed: number;
}

export interface Unit {
  isBuilding: false;
  id: number;
  owner: number;
  kind: UnitKind;
  stats: UnitStats;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  radius: number;
  alive: boolean;
  cooldown: number;
  retargetIn: number;
  target: Target | null;
  /** Baza spre care merge unitatea. */
  targetBase: number;
  /** Punctele de trecere (nodurile hărții) până la baza țintă. */
  path: Vec[];
  waypoint: number;
  /** De unde a început segmentul curent de drum (pentru deplasarea laterală pe culoar). */
  segmentStart: Vec;
  /** Deplasare laterală față de mijlocul culoarului, ca unitățile să nu meargă una în alta. */
  laneOffset: number;
  /** Timpul rămas din animația de atac (pentru grafică). */
  attackFlash: number;
  /** Efectele temporare de la abilitățile eroilor (de exemplu Testudo), până la momentul `until`. */
  buffs: ActiveBuff[];
  /** Aura unui erou aliat din apropiere (recalculată la fiecare pas), sau null. */
  aura: BuffEffect | null;
  /** Doar pentru eroi: momentul de la care poate fi folosită din nou fiecare abilitate. */
  abilityReadyAt: number[];
  /** Formația din care face parte (după evenimentul formațiilor); null = merge pe cont propriu. */
  formation: Formation | null;
  /** Locul unității în formație, față de punctul de conducere. */
  rank: Rank;
}

/** Ce are nevoie cineva ca să meargă pe culoare: o unitate sau punctul de conducere al unei formații. */
interface Walker {
  id: number;
  owner: number;
  x: number;
  y: number;
  /** Raza (0 pentru punctul de conducere al unei formații). */
  radius: number;
  targetBase: number;
  path: Vec[];
  waypoint: number;
  segmentStart: Vec;
  laneOffset: number;
}

/**
 * O formație de luptă: grupul trimis pe un culoar într-un val, după ce jucătorul a ales o formație.
 * Un punct de conducere (invizibil) merge pe mijlocul culoarului, cu pasul formației,
 * iar fiecare soldat își ține locul față de el (vezi formationRanks). Când cineva din grup luptă,
 * toată formația se oprește și luptă împreună. Mașinile de asediu vin la urmă, în ritmul lor.
 */
export interface Formation extends Walker {
  type: FormationId;
  /** Direcția de mers (radiani), rotită lin la cotituri ca rândurile să nu se rupă. */
  heading: number;
  members: Unit[];
  /** De câte secunde așteaptă formația soldații rămași în urmă; 0 = nu așteaptă. */
  regroupTime: number;
  /** Dacă formația luptă acum (pentru șarja penei: bonusul ține câteva secunde de la începutul luptei). */
  fighting: boolean;
  chargeUntil: number;
  alive: boolean;
}

/** Evenimentul formațiilor, cât timp jucătorii aleg (jocul stă pe loc). */
export interface FormationChoice {
  wave: number;
  /** Aurul oferit în locul formației. */
  gold: number;
  /** Ce a ales fiecare jucător (null = încă n-a ales). */
  picks: (FormationPick | null)[];
}

export type ActiveBuff = BuffEffect & { until: number };

export type Target = Unit | Building;

export interface Projectile {
  /** Identificator unic (în multiplayer, clientul potrivește proiectilele între două stări primite de la server). */
  id: number;
  owner: number;
  x: number;
  y: number;
  /** De unde a pornit proiectilul (pentru grafică: traiectoria în arc). */
  originX: number;
  originY: number;
  target: Target;
  damage: number;
  /** Clasa unității care a tras (pentru counter-e); null pentru clădiri. */
  attackerClass: UnitClass | null;
  /** Multiplicatorul de daune dacă ținta e o clădire. */
  buildingMult: number;
  /** Cine a tras: o unitate, castelul sau un turn (pentru grafică: de la ce înălțime pleacă). */
  source: 'unit' | 'castle' | 'tower';
  /** Cum arată proiectilul: săgeată sau piatră (castelele și mașinile de asediu aruncă pietre). */
  visual: 'arrow' | 'stone';
  alive: boolean;
}

/** O vrajă folosită chiar acum de un preot. E doar pentru grafică: ce face vraja s-a întâmplat deja. */
export interface SpellCast {
  /** Cine a făcut-o; vraja e cea din statisticile lui (`stats.spell`). */
  priest: Unit;
  /** Momentul (timpul jocului) în care a fost folosită; efectul se vede CAST_SECONDS secunde. */
  time: number;
  /** Pe rând, cei vindecați sau loviți de fulger; la grindină, doar cel din mijlocul ei. Efectul merge odată cu ei. */
  targets: Target[];
}

/** Până unde ajunge o vrajă care lovește o zonă, față de mijlocul țintei: la o clădire se măsoară de la marginea ei. */
export const areaReach = (target: Target, radius: number): number => (target.isBuilding ? target.radius : 0) + radius;

/** Cât se vede pe hartă efectul unei vrăji (secunde de joc). */
export const CAST_SECONDS = 0.6;

export interface PlayerState {
  slot: number;
  civ: CivDef;
  /** Numele afișat: al civilizației, cu „II”, „III”… dacă mai mulți jucători au aceeași civilizație. */
  name: string;
  /** Culoarea jucătorului (a civilizației; altă culoare pentru dublurile aceleiași civilizații). */
  color: number;
  css: string;
  isHuman: boolean;
  castle: Castle;
  /** Turnurile de apărare ale cetății, câte două la fiecare poartă. */
  towers: Tower[];
  /** Barăcile, câte una la fiecare poartă (în ordinea porților). */
  barracks: Barracks[];
  /** Porțile cetății, câte una pentru fiecare culoar care pleacă din castel. */
  gates: GateLayout[];
  /** Personalitatea calculatorului (null pentru jucătorul uman). */
  personality: Personality | null;
  /** Formația aleasă la evenimentul formațiilor (null = fără formație: fiecare soldat merge cu viteza lui). */
  formation: FormationId | null;
  gold: number;
  /** Nivelul fiecărui upgrade cumpărat la castel (cele de la barăci sunt în `Barracks.levels`). */
  levels: CastleLevels;
  /** De câte ori a cumpărat un val în plus. */
  reinforcements: number;
  /** Momentul (timpul jocului) de la care abilitatea „Reinforcements” poate fi folosită din nou. */
  reinforceReadyAt: number;
  /** Momentul (timpul jocului) de la care abilitatea castelului („Castle Wrath”) poate fi folosită din nou. */
  wrathReadyAt: number;
  /** Momentul de la care eroul poate fi cumpărat din nou (după moartea lui). */
  heroReadyAt: number;
  /** De câte ori a cumpărat eroul. */
  heroesBought: number;
  /** Nivelul eroului (de la 1, fără limită); rămâne și după ce eroul moare. */
  heroLevel: number;
  /** Experiența strânsă spre nivelul următor (heroXpToNext(heroLevel) ca să treacă de nivel). */
  heroXp: number;
  /** Nivelul monumentului („Victory Monument”, 0 = nu are): unitățile lui aduc mai mult aur celor care le ucid. */
  monument: number;
  kills: number;
  unitsLost: number;
  /** Statisticile meciului, pentru ecranul de la final. */
  stats: PlayerStats;
  eliminatedAt: number | null;
  /** Locul final (1 = câștigător), setat la eliminare sau la final. */
  place: number | null;
}

/** Ce s-a întâmplat cu un jucător pe parcursul meciului (pentru ecranul de statistici). */
export interface PlayerStats {
  /** Unități trimise pe hartă, pe tipuri (valuri normale și valuri cumpărate). */
  unitsTrained: Record<UnitKind, number>;
  /** Daune făcute unităților inamice (după armură și counter-e). */
  damageToUnits: number;
  /** Daune făcute clădirilor inamice (castele, turnuri, barăci). */
  damageToBuildings: number;
  /** Viață refăcută unităților proprii, de preoți și de abilitățile eroului. */
  healing: number;
  towersDestroyed: number;
  barracksDestroyed: number;
  castlesDestroyed: number;
  /** Tot aurul primit: venitul pe secundă și recompensele pentru ucideri și clădiri. */
  goldEarned: number;
  /** Partea din `goldEarned` adusă de specialitatea imperiului (vezi specialties.ts). */
  specialtyGold: number;
  /** Aurul dat pe upgrade-uri și pe reclădirea barăcilor. */
  goldOnUpgrades: number;
  goldOnHeroes: number;
  /** Cea mai mare armată avută pe hartă în același timp. */
  peakArmy: number;
}

/** O „fotografie” a meciului, luată la intervale regulate (pentru graficele de la final). */
export interface StatsSample {
  time: number;
  players: {
    army: number;
    kills: number;
    goldEarned: number;
    /** Viața castelului, a turnurilor și a barăcilor, în procente din maxim. */
    defenses: number;
  }[];
}

/** La câte secunde de joc se ia o „fotografie” pentru grafice. */
export const STATS_SAMPLE_INTERVAL = 5;

const emptyStats = (): PlayerStats => ({
  unitsTrained: { melee: 0, ranged: 0, priest: 0, heavy: 0, siege: 0, hero: 0 },
  damageToUnits: 0,
  damageToBuildings: 0,
  healing: 0,
  towersDestroyed: 0,
  barracksDestroyed: 0,
  castlesDestroyed: 0,
  goldEarned: 0,
  specialtyGold: 0,
  goldOnUpgrades: 0,
  goldOnHeroes: 0,
  peakArmy: 0,
});

export type SimEvent =
  | { type: 'wave'; wave: number }
  | { type: 'castleDestroyed'; slot: number; by: number }
  /** `lane` e culoarul pe care îl păzea turnul (baza spre care duce). */
  | { type: 'towerDestroyed'; slot: number; lane: number; by: number }
  /** Baraca de pe culoarul spre baza `lane` a fost distrusă. */
  | { type: 'barracksDestroyed'; slot: number; lane: number; by: number }
  /** Baraca de pe culoarul spre baza `lane` a început să fie reclădită; `barracksRebuilt` = e gata. */
  | { type: 'rebuildStarted'; slot: number; lane: number }
  | { type: 'barracksRebuilt'; slot: number; lane: number }
  /** `lane`: culoarul barăcii la care s-a cumpărat; lipsește la upgrade-urile castelului. */
  | { type: 'upgrade'; slot: number; id: UpgradeId; level: number; lane?: number }
  | { type: 'reinforcements'; slot: number }
  /** `survivors`: jucătorii al căror erou a fost în zonă și a scăpat (a pierdut doar MAX_UNIT_HP). */
  | { type: 'wrath'; slot: number; killed: number; survivors: number[] }
  /** Un erou a pornit pe culoarul spre baza `lane`. */
  | { type: 'hero'; slot: number; lane: number }
  /** Un erou și-a folosit abilitatea `ability` (0 sau 1), cu efectul centrat în (x, y). */
  | { type: 'heroAbility'; slot: number; ability: number; x: number; y: number }
  | { type: 'heroDied'; slot: number; by: number }
  /** Eroul jucătorului a ajuns la nivelul `level`. */
  | { type: 'heroLevel'; slot: number; level: number }
  /** Monumentul jucătorului a ajuns la nivelul `level` (0 = a căzut). */
  | { type: 'monument'; slot: number; level: number }
  /** A început evenimentul formațiilor: jocul stă pe loc până aleg toți jucătorii. */
  | { type: 'formationChoice'; wave: number; gold: number }
  /** Toți au ales: ce a ales fiecare jucător (pe poziții). */
  | { type: 'formationsChosen'; picks: FormationPick[] }
  | { type: 'gameOver'; winner: number };

export interface SimOptions {
  /** Civilizația fiecărei poziții (0..3). */
  civs: CivId[];
  /** Poziția jucătorului uman; -1 înseamnă că toți patru sunt controlați de calculator. */
  humanSlot: number;
  /** În multiplayer: toate pozițiile jucate de oameni (dacă e dat, înlocuiește `humanSlot`). */
  humanSlots?: number[];
  seed?: number;
  /** Personalitatea fiecărui calculator (pe poziții); implicit sunt amestecate la întâmplare. */
  personalities?: Personality[];
  /**
   * Evenimentul formațiilor: 'random' (implicit) = apare sau nu, la întâmplare; 'off' = nu apare;
   * un număr = apare sigur, la începutul valului cu acel număr.
   */
  formationEvent?: 'random' | 'off' | number;
}

const MELEE_AGGRO = 150;
const RANGED_AGGRO_EXTRA = 60;
const LEASH_FACTOR = 1.6;
const RETARGET_INTERVAL = 0.4;
/** Un preot care n-are pe cine vindeca se uită din nou după răniți abia peste atâtea secunde. */
const HEAL_RECHECK = 0.3;
const WAYPOINT_REACHED = 14;
const SPAWN_SPACING = 11;
/** La ce distanță de centrul castelului se adună grupurile: în fața barăcii sau în curte, lângă castel (vezi musterDistance). */
const BARRACKS_DOOR = BASE.gateDistance + BARRACKS.radius + 8;
const CASTLE_DOOR = CASTLE.radius + 6;
/** Câte rânduri încap în curte, între castel și baracă: acolo, un val mai mare stă pe mai multe coloane. */
const COURTYARD_ROWS = 4;
/** Cât de departe de drumul ei poate ajunge o unitate (urmărind inamici) până își alege alt culoar. */
const OFF_ROUTE = 80;
/** Cât de lată e o poartă a cetății, de la un turn la celălalt: de aici începe culoarul ei. */
const GATE_WIDTH = 2 * (BARRACKS.radius + BASE.gatePassage);

// Formații de luptă
/** Dacă un soldat (nu mașinile de asediu) e mai departe de atât de locul lui, formația îl așteaptă... */
const REGROUP_LAG = 25;
/** ...până ajunge la mai puțin de atât... */
const REGROUP_DONE = 8;
/** ...dar nu la nesfârșit (de exemplu, un soldat blocat în îmbulzeala unei lupte): după atâtea secunde pleacă. */
const REGROUP_MAX_WAIT = 5;
/** Cât de repede se rotește formația la cotituri (radiani pe secundă). */
const TURN_RATE = 1.5;
/**
 * Un soldat care stă pe loc atâtea secunde, mai departe de RANK_LOST_DISTANCE de locul lui din formație
 * (de exemplu, a rămas lipit de un turn sau de marginea culoarului după o urmărire), iese din formație
 * și merge mai departe singur, de pe culoarul unde a ajuns.
 */
const RANK_LOST_SECONDS = 4;
const RANK_LOST_DISTANCE = 40;
/** Ajunsă pe terenul unei cetăți inamice, formația se desface și fiecare atacă pe cont propriu. */
const ASSAULT_DISTANCE = BASE.groundRadius + 40;

export class Simulation {
  time = 0;
  wave = 0;
  nextWaveAt = FIRST_WAVE_DELAY;
  winner: number | null = null;
  readonly players: PlayerState[];
  /** Evoluția meciului în timp, câte o „fotografie” la fiecare STATS_SAMPLE_INTERVAL secunde și una la final. */
  readonly history: StatsSample[] = [];
  private nextSampleAt = 0;
  private nextMonumentCheck = MONUMENT.startAfter;
  units: Unit[] = [];
  projectiles: Projectile[] = [];
  /** Vrăjile preoților care se văd acum pe hartă, de la cea mai veche la cea mai nouă. */
  casts: SpellCast[] = [];
  formations: Formation[] = [];
  /** La ce val apare evenimentul formațiilor (null = nu apare în meciul ăsta). */
  readonly formationWave: number | null;
  /** Evenimentul formațiilor, cât timp jucătorii aleg; null în rest. Cât timp nu e null, jocul stă pe loc. */
  formationChoice: FormationChoice | null = null;
  private formationEventDone = false;
  /** Unde stă pe loc (și de când) fiecare soldat care nu reușește să-și ajungă locul din formație (vezi keepRank). */
  private rankStuck = new WeakMap<Unit, { x: number; y: number; since: number }>();
  /** Evenimente noi de la ultima citire; interfața le golește cu takeEvents(). */
  private events: SimEvent[] = [];
  private nextUnitId = 1;
  private readonly rng: Rng;
  private readonly grid = new SpatialGrid<Unit>(WORLD_SIZE, 80);
  private ais: AiPlayer[] = [];
  private nextProjectileId = 1;
  /** Personalitatea pe care o primește fiecare poziție dacă ajunge controlată de calculator. */
  private readonly personalityBySlot: Personality[];
  private readonly seed: number;
  /** Pe culoarul din mijloc, după ce baza opusă cade, valurile merg pe rând spre stânga și spre dreapta. */
  private readonly middleTurn = [0, 0, 0, 0];

  constructor(opts: SimOptions) {
    if (opts.civs.length !== 4) throw new Error('The simulation needs exactly 4 civilizations');
    const seed = opts.seed ?? Date.now();
    this.rng = new Rng(seed);
    const personalities = opts.personalities ?? this.rng.shuffle(PERSONALITIES);
    this.personalityBySlot = personalities;
    this.seed = seed;
    const humans = opts.humanSlots ?? [opts.humanSlot];
    this.formationWave = pickFormationWave(opts.formationEvent ?? 'random', new Rng(seed * 13 + 5));
    const looks = playerLooks(opts.civs);
    this.players = opts.civs.map((civId, slot) => ({
      slot,
      civ: CIV_BY_ID[civId],
      ...looks[slot],
      isHuman: humans.includes(slot),
      personality: humans.includes(slot) ? null : personalities[slot],
      formation: null,
      gold: ECONOMY.startGold,
      levels: emptyCastleLevels(),
      reinforcements: 0,
      reinforceReadyAt: REINFORCEMENTS.firstReady,
      wrathReadyAt: CASTLE_WRATH.firstReady,
      heroReadyAt: 0,
      heroesBought: 0,
      heroLevel: 1,
      heroXp: 0,
      monument: 0,
      castle: {
        isBuilding: true,
        type: 'castle',
        owner: slot,
        x: CASTLE_POS[slot].x,
        y: CASTLE_POS[slot].y,
        hp: CASTLE.hp,
        maxHp: CASTLE.hp,
        armor: CASTLE.armor,
        radius: CASTLE.radius,
        alive: true,
        cooldown: 0,
      },
      gates: baseGates(slot),
      towers: baseGates(slot).flatMap((g, gate) =>
        g.towers.map(
          (pos): Tower => ({
            isBuilding: true,
            type: 'tower',
            gate,
            owner: slot,
            x: pos.x,
            y: pos.y,
            hp: TOWER.hp,
            maxHp: TOWER.hp,
            armor: TOWER.armor,
            radius: TOWER.radius,
            alive: true,
            cooldown: 0,
          }),
        ),
      ),
      barracks: baseGates(slot).map(
        (g, gate): Barracks => ({
          isBuilding: true,
          type: 'barracks',
          gate,
          lane: g.lane,
          levels: emptyBarracksLevels(),
          rebuiltAt: null,
          wavesMissed: 0,
          owner: slot,
          x: g.barracks.x,
          y: g.barracks.y,
          hp: BARRACKS.hp,
          maxHp: BARRACKS.hp,
          armor: BARRACKS.armor,
          radius: BARRACKS.radius,
          alive: true,
          cooldown: 0,
        }),
      ),
      kills: 0,
      unitsLost: 0,
      stats: emptyStats(),
      eliminatedAt: null,
      place: null,
    }));
    for (const p of this.players) if (p.personality) this.ais.push(this.makeAi(p.slot, p.personality));
    this.recordSample();
  }

  private makeAi(slot: number, personality: Personality): AiPlayer {
    return new AiPlayer(slot, personality, new Rng(this.seed * 31 + slot * 7919 + 1));
  }

  /**
   * Schimbă cine controlează o poziție în timpul meciului (multiplayer): când un om iese din joc,
   * calculatorul îi preia imperiul; când se întoarce, îl primește înapoi.
   */
  setHuman(slot: number, human: boolean): void {
    const p = this.players[slot];
    if (p.isHuman === human) return;
    p.isHuman = human;
    if (human) {
      p.personality = null;
      this.ais = this.ais.filter((a) => a.slot !== slot);
    } else {
      p.personality = this.personalityBySlot[slot];
      const ai = this.makeAi(slot, p.personality);
      this.ais.push(ai);
      // Dacă omul iese chiar când se alege formația, calculatorul alege în locul lui (altfel jocul ar sta pe loc).
      if (this.formationChoice && this.formationChoice.picks[slot] === null) this.chooseFormation(slot, ai.chooseFormation(this.wave));
    }
  }

  // ---------------------------------------------------------------- evenimentul formațiilor

  /** Pornește evenimentul: jocul stă pe loc până aleg toți; calculatoarele aleg pe loc. */
  private openFormationChoice(): void {
    this.formationEventDone = true;
    const gold = formationGold(this.wave);
    // Jucătorii eliminați nu mai au ce alege.
    this.formationChoice = { wave: this.wave, gold, picks: this.players.map((p) => (p.castle.alive ? null : 'gold')) };
    this.events.push({ type: 'formationChoice', wave: this.wave, gold });
    for (const ai of this.ais) if (this.players[ai.slot].castle.alive) this.chooseFormation(ai.slot, ai.chooseFormation(this.wave));
  }

  /** Alegerea unui jucător la evenimentul formațiilor. Întoarce false dacă nu se poate (nu e eveniment, a ales deja). */
  chooseFormation(slot: number, pick: FormationPick): boolean {
    const c = this.formationChoice;
    if (!c || c.picks[slot] !== null || !(pick === 'gold' || pick in FORMATIONS)) return false;
    c.picks[slot] = pick;
    if (c.picks.every((x) => x !== null)) {
      for (const p of this.players) {
        const choice = c.picks[p.slot]!;
        if (!p.castle.alive) continue;
        if (choice === 'gold') p.gold += c.gold; // Nu e aur câștigat: altfel ar ridica un Victory Monument pentru un avans pe care nu-l are.
        else p.formation = choice;
      }
      this.formationChoice = null;
      this.events.push({ type: 'formationsChosen', picks: c.picks as FormationPick[] });
    }
    return true;
  }

  get isOver(): boolean {
    return this.winner !== null;
  }

  /** Calculatorul care controlează o poziție (undefined pentru jucătorul uman). */
  aiFor(slot: number): AiPlayer | undefined {
    return this.ais.find((a) => a.slot === slot);
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  aliveSlots(): number[] {
    return this.players.filter((p) => p.castle.alive).map((p) => p.slot);
  }

  /** O poartă e deschisă pentru inamici când ambele turnuri care o păzesc au fost distruse: de acum îi pot ataca baraca. */
  gateOpen(slot: number, gate: number): boolean {
    return this.players[slot].towers.every((t) => t.gate !== gate || !t.alive);
  }

  /** Castelul poate fi atacat doar după ce, pe un culoar, au căzut și turnurile, și baraca dintre ele. */
  castleExposed(slot: number): boolean {
    return this.players[slot].barracks.some((b) => !b.alive && this.gateOpen(slot, b.gate));
  }

  /**
   * True dacă inamicii pot ataca acum clădirea. O cetate se cucerește pe rând, pe oricare culoar: întâi cele două turnuri,
   * apoi baraca dintre ele, apoi castelul. O baracă reclădită îl apără din nou.
   */
  attackable(b: Building): boolean {
    if (!b.alive) return false;
    if (b.type === 'castle') return this.castleExposed(b.owner);
    return b.type === 'tower' || this.gateOpen(b.owner, (b as Barracks).gate);
  }

  /** Câte turnuri mai are în picioare un jucător. */
  towersAlive(slot: number): number {
    return this.players[slot].towers.filter((t) => t.alive).length;
  }

  /** Baraca de pe culoarul spre baza `lane` (una din laneTargets); undefined dacă nu există un asemenea culoar. */
  barracksOf(slot: number, lane: number | undefined): Barracks | undefined {
    return this.players[slot].barracks.find((b) => b.lane === lane);
  }

  /** Câte barăci mai are în picioare un jucător. */
  barracksAlive(slot: number): number {
    return this.players[slot].barracks.filter((b) => b.alive).length;
  }

  unitCount(slot: number): number {
    let n = 0;
    for (const u of this.units) if (u.alive && u.owner === slot) n++;
    return n;
  }

  // ---------------------------------------------------------------- economie

  /** Aurul pe secundă al unui jucător. */
  income(slot: number): number {
    return ECONOMY.baseIncome + ECONOMY.incomePerTrade * this.players[slot].levels.trade;
  }

  // Upgrade-urile castelului (toată armata, cetatea) se cumpără fără `lane`; cele ale unei barăci, cu baza spre care
  // duce culoarul ei. La o baracă distrusă nu se poate cumpăra nimic până nu e reclădită.

  /** Nivelul la care a ajuns un upgrade: al castelului sau al barăcii de pe culoarul `lane` (0 dacă nu există baraca). */
  upgradeLevel(slot: number, id: UpgradeId, lane?: number): number {
    return isBarracksUpgrade(id) ? (this.barracksOf(slot, lane)?.levels[id] ?? 0) : this.players[slot].levels[id];
  }

  /** Costul următorului nivel al unui upgrade, sau null dacă nu se poate cumpăra (nivel maxim, blocat, baracă distrusă). */
  upgradeCost(slot: number, id: UpgradeId, lane?: number): number | null {
    const def = UPGRADE_BY_ID[id];
    const level = this.upgradeLevel(slot, id, lane);
    if (!this.players[slot].castle.alive || this.isOver || level >= def.maxLevel) return null;
    if (isBarracksUpgrade(id) && !this.barracksOf(slot, lane)?.alive) return null;
    return this.upgradeLocked(slot, id, lane) === null ? def.cost(level) : null;
  }

  /**
   * Nivelul barăcii (0 = Tier 1) de care e nevoie ca să cumperi următorul nivel, dacă încă nu-l are;
   * null dacă upgrade-ul nu e blocat (Conscription e blocat, de exemplu, după primul bloc de soldați, până la Tier 2).
   */
  upgradeLocked(slot: number, id: UpgradeId, lane?: number): number | null {
    const def = UPGRADE_BY_ID[id];
    const level = this.upgradeLevel(slot, id, lane);
    if (!def.tierNeeded || level >= def.maxLevel) return null;
    const need = def.tierNeeded(level);
    return this.upgradeLevel(slot, 'tier', lane) < need ? need : null;
  }

  canBuy(slot: number, id: UpgradeId, lane?: number): boolean {
    const cost = this.upgradeCost(slot, id, lane);
    return cost !== null && this.players[slot].gold >= cost;
  }

  /** Cumpără următorul nivel al unui upgrade. Întoarce false dacă nu se poate (aur insuficient, nivel maxim, baracă distrusă). */
  buy(slot: number, id: UpgradeId, lane?: number): boolean {
    if (!Object.hasOwn(UPGRADE_BY_ID, id)) return false;
    const cost = this.upgradeCost(slot, id, lane);
    const p = this.players[slot];
    if (cost === null || p.gold < cost) return false;
    p.gold -= cost;
    p.stats.goldOnUpgrades += cost;
    if (isBarracksUpgrade(id)) {
      const level = ++this.barracksOf(slot, lane)!.levels[id];
      this.events.push({ type: 'upgrade', slot, id, level, lane });
      return true;
    }
    p.levels[id]++;
    if (id === 'fortify') this.fortify(p);
    this.events.push({ type: 'upgrade', slot, id, level: p.levels[id] });
    return true;
  }

  /** Un nivel de „Fortify Castle”: clădirile primesc viață maximă în plus, iar cele în picioare și viața câștigată. */
  private fortify(p: PlayerState): void {
    const add = (b: Building, baseHp: number) => {
      const extra = baseHp * EFFECTS.fortifyHpPerLevel;
      b.maxHp += extra;
      if (b.alive) b.hp += extra;
    };
    add(p.castle, CASTLE.hp);
    for (const t of p.towers) add(t, TOWER.hp);
    for (const b of p.barracks) add(b, BARRACKS.hp);
  }

  // ---------------------------------------------------------------- reclădirea barăcilor

  /**
   * Costul reclădirii barăcii de pe culoarul `lane`, sau null dacă nu e nimic de plătit (e în picioare, se reclădește
   * deja, castelul a căzut).
   */
  rebuildCost(slot: number, lane: number): number | null {
    const b = this.barracksOf(slot, lane);
    if (!b || b.alive || b.rebuiltAt !== null || !this.players[slot].castle.alive || this.isOver) return null;
    return BARRACKS.rebuildCost;
  }

  /** Secundele rămase până când e gata baraca de pe culoarul `lane`, sau null dacă nu se reclădește acum. */
  rebuildLeft(slot: number, lane: number): number | null {
    const at = this.barracksOf(slot, lane)?.rebuiltAt ?? null;
    // În multiplayer, ceasul paginii e puțin în urma serverului: la început ar arăta mai mult decât durează.
    return at === null ? null : Math.min(BARRACKS.rebuildTime, Math.max(0, at - this.time));
  }

  /**
   * Începe reclădirea unei barăci distruse, chiar și cu inamici lângă ruine; e gata peste BARRACKS.rebuildTime secunde.
   * Întoarce false dacă nu se poate (aur insuficient, baraca e în picioare sau se reclădește deja).
   */
  rebuild(slot: number, lane: number): boolean {
    const cost = this.rebuildCost(slot, lane);
    const p = this.players[slot];
    if (cost === null || p.gold < cost) return false;
    p.gold -= cost;
    p.stats.goldOnUpgrades += cost;
    this.barracksOf(slot, lane)!.rebuiltAt = this.time + BARRACKS.rebuildTime;
    this.events.push({ type: 'rebuildStarted', slot, lane });
    return true;
  }

  /**
   * Ridică barăcile a căror reclădire s-a terminat, cu toată viața și cu ce s-a cumpărat la ele înainte. Valurile sărite
   * se uită abia când pleacă unul: dacă baraca e dărâmată iar până atunci, culoarul nu-și pierde rândul.
   */
  private finishRebuilds(p: PlayerState): void {
    for (const b of p.barracks) {
      if (b.rebuiltAt === null || this.time < b.rebuiltAt) continue;
      Object.assign(b, { alive: true, hp: b.maxHp, rebuiltAt: null });
      this.events.push({ type: 'barracksRebuilt', slot: p.slot, lane: b.lane });
    }
  }

  // ---------------------------------------------------------------- abilitatea „Reinforcements”

  /** Secundele rămase până când „Reinforcements” poate fi folosit (0 = gata), sau null dacă nu se mai poate. */
  reinforceCooldown(slot: number): number | null {
    const p = this.players[slot];
    if (!p.castle.alive || this.isOver) return null;
    return Math.max(0, p.reinforceReadyAt - this.time);
  }

  /**
   * Trimite imediat un val în plus, gratuit, cu aceleași unități ca ultimul val normal, pe toate culoarele (unde baraca
   * e distrusă, din castel). Apoi abilitatea se reîncarcă. Valurile normale nu se schimbă. Întoarce false dacă nu e gata.
   */
  callReinforcements(slot: number): boolean {
    if (this.reinforceCooldown(slot) !== 0) return false;
    const p = this.players[slot];
    p.reinforceReadyAt = this.time + REINFORCEMENTS.cooldown;
    p.reinforcements++;
    for (const b of p.barracks) this.spawnLaneWave(p, b, waveComposition(Math.max(0, this.wave - 1)));
    this.events.push({ type: 'reinforcements', slot });
    return true;
  }

  // ---------------------------------------------------------------- eroul

  /** Eroul viu al unui jucător, dacă are unul pe hartă. */
  heroOf(slot: number): Unit | undefined {
    return this.units.find((u) => u.alive && u.owner === slot && u.kind === 'hero');
  }

  /**
   * Secundele rămase până când eroul poate fi cumpărat din nou (0 = acum), sau null dacă nu se mai poate.
   * Așteptarea pornește când moare eroul; cât e în viață, nu se poate cumpăra altul (vezi heroCost).
   */
  heroCooldown(slot: number): number | null {
    const p = this.players[slot];
    if (!p.castle.alive || this.isOver) return null;
    return Math.max(0, p.heroReadyAt - this.time);
  }

  /** Costul eroului, sau null dacă acum nu poate fi cumpărat (se reîncarcă sau e deja pe hartă). */
  heroCost(slot: number): number | null {
    if (this.heroCooldown(slot) !== 0 || this.heroOf(slot)) return null;
    return HERO.cost;
  }

  /** Cumpără eroul și îl trimite pe culoarul spre baza `lane` (una din laneTargets), dacă baraca de pe el e în picioare. */
  buyHero(slot: number, lane: number): boolean {
    const cost = this.heroCost(slot);
    const p = this.players[slot];
    if (cost === null || p.gold < cost || !this.barracksOf(slot, lane)?.alive) return false;
    const route = this.laneFor(slot, lane);
    if (!route) return false;
    p.gold -= cost;
    p.stats.goldOnHeroes += cost;
    p.heroesBought++;
    this.spawnGroup(p, route.route, route.targetBase, ['hero'], lane);
    this.events.push({ type: 'hero', slot, lane });
    return true;
  }

  /** Moartea eroului: de acum pornește așteptarea până poate fi cumpărat din nou (o singură dată pentru fiecare erou). */
  private heroDown(h: Unit): void {
    const p = this.players[h.owner];
    if (p.heroReadyAt <= this.time) p.heroReadyAt = this.time + heroRespawnTime(p.heroLevel);
  }

  /** Eroul jucătorului primește experiență; poate trece peste mai multe nivele deodată. */
  private giveHeroXp(h: Unit, xp: number): void {
    const p = this.players[h.owner];
    p.heroXp += xp;
    while (p.heroXp >= heroXpToNext(p.heroLevel)) {
      p.heroXp -= heroXpToNext(p.heroLevel);
      p.heroLevel++;
      // Viața maximă crește, iar eroul primește și viața câștigată.
      const maxHp = h.stats.hp * heroHpFactor(p.heroLevel);
      if (h.alive) h.hp += maxHp - h.maxHp;
      h.maxHp = maxHp;
      this.events.push({ type: 'heroLevel', slot: h.owner, level: p.heroLevel });
    }
  }

  // ---------------------------------------------------------------- monumentul celui prea bun

  /** Aurul pe care îl aduce uciderea unei unități: recompensa ei, mărită de monumentul proprietarului. */
  unitBounty(u: Unit): number {
    return u.stats.bounty * this.bountyMult(u.owner);
  }

  /** De câte ori valorează mai mult unitățile unui jucător (1 = normal), din cauza monumentului lui. */
  bountyMult(slot: number): number {
    return 1 + MONUMENT.bountyPerLevel * this.players[slot].monument;
  }

  /**
   * Cine e prea bun: imperiul care a câștigat de departe cel mai mult aur primește monumentul (nivelul după cât de mare
   * e avansul față de al doilea imperiu încă în joc). Ceilalți nu au monument. Un nivel cade doar când avansul scade
   * clar sub prag (MONUMENT.hysteresis), ca monumentul să nu tot apară și dispară.
   */
  private updateMonuments(): void {
    const alive = this.players.filter((p) => p.castle.alive).sort((a, b) => b.stats.goldEarned - a.stats.goldEarned);
    const leader = alive.length >= 2 ? alive[0] : null;
    for (const p of this.players) {
      let level = 0;
      if (p === leader) {
        const second = alive[1].stats.goldEarned;
        const lead = p.stats.goldEarned - second;
        const ratio = p.stats.goldEarned / Math.max(1, second);
        const reached = (slack: number, minLead: number) =>
          lead >= minLead ? MONUMENT.ratios.filter((r) => ratio >= r - slack).length : 0;
        // Urcă la pragul atins; coboară doar sub prag minus hysteresis (și cu un avans mai mic decât minimul).
        level = Math.max(reached(0, MONUMENT.minLead), Math.min(p.monument, reached(MONUMENT.hysteresis, MONUMENT.minLead * 0.75)));
      }
      if (level !== p.monument) {
        p.monument = level;
        this.events.push({ type: 'monument', slot: p.slot, level });
      }
    }
  }

  /** Aura eroului unui jucător, întărită după nivelul eroului. */
  heroAura(slot: number): HeroAura {
    const p = this.players[slot];
    return scaleEffect(p.civ.hero.aura, heroPower(p.heroLevel));
  }

  /** Aurele eroilor: fiecare unitate din raza aurei unui erou aliat primește efectul, cât timp e acolo. */
  private applyAuras(): void {
    for (const u of this.units) u.aura = null;
    for (const h of this.units) {
      if (!h.alive || h.kind !== 'hero') continue;
      const aura = this.heroAura(h.owner);
      this.grid.query(h.x, h.y, aura.radius, (o) => {
        if (o.owner === h.owner && o.alive && dist(o, h) <= aura.radius) o.aura = aura;
      });
    }
  }

  /** Efectele de acum asupra unei unități (aura, abilitățile active și formația), combinate. */
  private mods(u: Unit): Required<BuffEffect> {
    const m = { damageMult: 1, armor: 0, attackSpeed: 1, damageTaken: 1 };
    const add = (b: BuffEffect) => {
      m.damageMult *= b.damageMult ?? 1;
      m.armor += b.armor ?? 0;
      m.attackSpeed *= b.attackSpeed ?? 1;
      m.damageTaken *= b.damageTaken ?? 1;
    };
    if (u.aura) add(u.aura);
    for (const b of u.buffs) if (b.until > this.time) add(b);
    if (u.formation) {
      const def = FORMATIONS[u.formation.type];
      add(def.bonus);
      if (def.charge && this.time < u.formation.chargeUntil) add(def.charge);
    }
    return m;
  }

  /** Unitățile vii din jurul unui punct (după distanța până la marginea lor). */
  private unitsNear(x: number, y: number, radius: number, pick: (o: Unit) => boolean): Unit[] {
    const out: Unit[] = [];
    this.grid.query(x, y, radius + 15, (o) => {
      if (o.alive && pick(o) && Math.hypot(o.x - x, o.y - y) - o.radius <= radius) out.push(o);
    });
    return out;
  }

  /** Eroul își folosește singur abilitățile, când are sens (destui inamici în jur, aliați răniți etc.). */
  private updateHeroAbilities(h: Unit): void {
    const def = this.players[h.owner].civ.hero;
    def.abilities.forEach((a, i) => {
      if (this.time < h.abilityReadyAt[i] || !h.alive) return;
      const at = this.castHeroAbility(h, a);
      if (!at) return;
      h.abilityReadyAt[i] = this.time + a.cooldown;
      this.events.push({ type: 'heroAbility', slot: h.owner, ability: i, x: at.x, y: at.y });
    });
  }

  /** Folosește abilitatea, dacă situația o cere; întoarce centrul efectului sau null dacă n-a folosit-o. */
  private castHeroAbility(h: Unit, a: HeroAbility): Vec | null {
    const enemy = (o: Unit) => o.owner !== h.owner;
    const ally = (o: Unit) => o.owner === h.owner;
    // Abilitățile cresc cu nivelul eroului.
    const power = heroPower(this.players[h.owner].heroLevel);
    switch (a.type) {
      case 'buff': {
        const enemies = this.unitsNear(h.x, h.y, a.radius + 60, enemy).length;
        const hurt = a.whenHurt !== undefined && h.hp / h.maxHp <= a.whenHurt && enemies > 0;
        if (enemies < a.minEnemies && !hurt) return null;
        const targets = a.selfOnly ? [h] : this.unitsNear(h.x, h.y, a.radius, ally);
        const effect = scaleEffect(a.effect, power);
        for (const t of targets) t.buffs.push({ ...effect, until: this.time + a.duration });
        return h;
      }
      case 'nova': {
        const hit = this.unitsNear(h.x, h.y, a.radius, enemy);
        if (hit.length < a.minEnemies) return null;
        for (const t of hit) this.dealDamage(t, a.damage * power, h.owner, 1, null, false, h);
        return h;
      }
      case 'volley': {
        // Ținta: inamicul din rază cu cei mai mulți inamici în jurul lui.
        let best: Unit | null = null;
        let bestHits: Unit[] = [];
        for (const c of this.unitsNear(h.x, h.y, a.range, enemy)) {
          const hits = this.unitsNear(c.x, c.y, a.radius, enemy);
          if (hits.length > bestHits.length) {
            best = c;
            bestHits = hits;
          }
        }
        if (!best || bestHits.length < a.minEnemies) return null;
        const at = { x: best.x, y: best.y };
        for (const t of bestHits) this.dealDamage(t, a.damage * power, h.owner, 1, null, false, h);
        return at;
      }
      case 'heal': {
        const allies = this.unitsNear(h.x, h.y, a.radius, ally);
        const missing = allies.reduce((s, o) => s + o.maxHp - o.hp, 0);
        if (missing < a.minMissing) return null;
        const fraction = Math.min(1, a.fraction * power);
        for (const o of allies) this.heal(o, o.maxHp * fraction);
        return h;
      }
    }
  }

  /** Reface viața unei unități, cel mult până la maxim, și o numără la statisticile jucătorului ei. */
  private heal(u: Unit, amount: number): void {
    const before = u.hp;
    u.hp = Math.min(u.maxHp, u.hp + amount);
    this.players[u.owner].stats.healing += u.hp - before;
  }

  // ---------------------------------------------------------------- preoții

  /**
   * Vraja unui preot care vindecă, pe cei mai răniți aliați din jur (după cât la sută din viață le-a rămas).
   * Mașinile de asediu nu sunt oameni, deci nu le poate vindeca, iar pe el însuși nu se vindecă.
   * O rană mai mică decât vraja nu merită: preotul o păstrează pentru cineva care are nevoie de ea.
   */
  private castHeal(u: Unit, spell: Extract<PriestSpell, { type: 'heal' }>): void {
    const hurt = this.unitsNear(
      u.x,
      u.y,
      spell.radius,
      (o) => o.owner === u.owner && o !== u && o.kind !== 'siege' && o.maxHp - o.hp >= spell.amount,
    );
    if (hurt.length === 0) {
      u.cooldown = HEAL_RECHECK;
      return;
    }
    const healed = hurt.sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp).slice(0, spell.targets);
    for (const o of healed) this.heal(o, spell.amount);
    this.startCooldown(u);
    this.showCast(u, healed);
  }

  /** Vraja unui preot care atacă: fulgerul (sare de la un inamic la altul) sau grindina (lovește o zonă). */
  private castAttackSpell(u: Unit, t: Target, spell: Exclude<PriestSpell, { type: 'heal' }>, buildingMult: number): void {
    const hit: Target[] = [t];
    const enemyNear = (at: Target, radius: number) =>
      this.unitsNear(at.x, at.y, radius, (o) => o.owner !== u.owner && !hit.includes(o)).sort((a, b) => dist(a, at) - dist(b, at));
    if (spell.type === 'chain') {
      for (let i = 0; i < spell.jumps; i++) {
        const from = hit[hit.length - 1];
        const next = enemyNear(from, from.radius + spell.jumpRange)[0];
        if (!next) break;
        hit.push(next);
      }
    } else {
      hit.push(...enemyNear(t, areaReach(t, spell.radius)).slice(0, spell.targets - 1));
    }
    this.showCast(u, spell.type === 'chain' ? hit : [t]);
    const damage = this.unitDamage(u);
    const falloff = spell.type === 'chain' ? spell.falloff : 1;
    hit.forEach((o, i) => this.dealDamage(o, damage * falloff ** i, u.owner, buildingMult, u.stats.unitClass, false, u));
  }

  private showCast(priest: Unit, targets: Target[]): void {
    this.casts.push({ priest, time: this.time, targets });
  }

  // ---------------------------------------------------------------- abilitatea castelului

  /** Secundele rămase până când abilitatea castelului poate fi folosită (0 = gata), sau null dacă nu se mai poate. */
  wrathCooldown(slot: number): number | null {
    const p = this.players[slot];
    if (!p.castle.alive || this.isOver) return null;
    return Math.max(0, p.wrathReadyAt - this.time);
  }

  /**
   * True dacă punctul e în zona abilității castelului: în cercul din jurul cetății
   * sau pe unul din culoarele care pleacă din castel, până la CASTLE_WRATH.laneReach de castel.
   */
  inWrathZone(slot: number, p: Vec): boolean {
    const c = this.players[slot].castle;
    if (dist(p, c) <= CASTLE_WRATH.radius) return true;
    for (const g of this.players[slot].gates) {
      const along = (p.x - c.x) * g.dir.x + (p.y - c.y) * g.dir.y;
      const across = Math.abs(-(p.x - c.x) * g.dir.y + (p.y - c.y) * g.dir.x);
      if (along >= 0 && along <= CASTLE_WRATH.laneReach && across <= LANE_WIDTH / 2 + 10) return true;
    }
    return false;
  }

  /** Cât din daune ajung la o unitate: cu „Fortify Castle”, mai puține cât luptă lângă cetatea ei (în zona Castle Wrath). */
  private homeGuard(u: Unit): number {
    const { castle, levels } = this.players[u.owner];
    if (levels.fortify === 0 || !castle.alive || !this.inWrathZone(u.owner, u)) return 1;
    return 1 - EFFECTS.fortifyGuardPerLevel * levels.fortify;
  }

  /** Câte unități inamice sunt acum în zona abilității castelului. */
  enemiesInWrathZone(slot: number): number {
    let n = 0;
    for (const u of this.units) if (u.alive && u.owner !== slot && this.inWrathZone(slot, u)) n++;
    return n;
  }

  /**
   * „Castle Wrath”: ucide pe loc toate unitățile inamice din jurul cetății și de pe culoarele ei (până la o distanță),
   * apoi abilitatea se reîncarcă. Eroii inamici pierd doar MAX_UNIT_HP. Întoarce false dacă nu e gata.
   */
  castWrath(slot: number): boolean {
    if (this.wrathCooldown(slot) !== 0) return false;
    const p = this.players[slot];
    p.wrathReadyAt = this.time + CASTLE_WRATH.cooldown;
    let killed = 0;
    const survivors: number[] = [];
    for (const u of this.units) {
      if (!u.alive || u.owner === slot || !this.inWrathZone(slot, u)) continue;
      // Eroii nu mor pe loc: pierd cât are cea mai rezistentă unitate obișnuită. Unul cu mai multă viață scapă,
      // deci un erou cu nivel mare rezistă, iar unul slăbit în luptă moare.
      this.dealDamage(u, u.kind === 'hero' ? MAX_UNIT_HP : u.hp, slot, 1, null, true);
      if (!u.alive) killed++;
      else if (u.kind === 'hero') survivors.push(u.owner);
    }
    for (const pr of this.projectiles) if (!pr.target.alive) pr.alive = false;
    // Jurnalul spune și cine a scăpat: altfel jucătorul vede doar „N enemies destroyed” și eroul încă în picioare.
    this.events.push({ type: 'wrath', slot, killed, survivors });
    return true;
  }

  /** Daunele unei unități, cu upgrade-ul „Forged Weapons” (se aplică și unităților deja pe hartă), unirea dacilor și nivelul eroului. */
  unitDamage(u: Unit): number {
    const p = this.players[u.owner];
    const level = u.kind === 'hero' ? heroDamageFactor(p.heroLevel) : 1;
    const upgrades = 1 + EFFECTS.attackPerLevel * p.levels.attack + armyDamageBonus(p.civ, p.levels);
    return u.stats.damage * upgrades * this.mods(u).damageMult * level;
  }

  /** Armura unei entități; la unități include upgrade-ul „Tempered Armor”. */
  armorOf(t: Target): number {
    return t.isBuilding ? t.armor : t.stats.armor + EFFECTS.armorPerLevel * this.players[t.owner].levels.armor + this.mods(t).armor;
  }

  castleDamage(slot: number): number {
    return CASTLE.damage * (1 + EFFECTS.fortifyDamagePerLevel * this.players[slot].levels.fortify);
  }

  /** Daunele unei clădiri care trage (castel sau turn), cu upgrade-ul „Fortify Castle”. */
  buildingDamage(b: Castle | Tower): number {
    const base = b.type === 'castle' ? CASTLE.damage : TOWER.damage;
    return base * (1 + EFFECTS.fortifyDamagePerLevel * this.players[b.owner].levels.fortify);
  }

  step(dt: number): void {
    // Cât timp jucătorii aleg formațiile, jocul stă pe loc.
    if (this.isOver || this.formationChoice) return;
    if (!this.formationEventDone && this.wave === this.formationWave && this.time + dt >= this.nextWaveAt) {
      // Evenimentul vine chiar înaintea valului, ca valul acesta să plece deja în formație.
      this.openFormationChoice();
      if (this.formationChoice) return;
    }
    this.time += dt;

    for (const p of this.players) {
      if (!p.castle.alive) continue;
      this.earn(p, this.income(p.slot) * dt);
      this.finishRebuilds(p);
    }
    if (this.time >= this.nextMonumentCheck) {
      this.nextMonumentCheck += MONUMENT.checkEvery;
      this.updateMonuments();
    }
    for (const ai of this.ais) ai.update(this);

    if (this.time >= this.nextWaveAt) {
      this.spawnWave();
      this.wave++;
      this.nextWaveAt += WAVE_INTERVAL;
      this.events.push({ type: 'wave', wave: this.wave });
    }

    this.grid.clear();
    for (const u of this.units) if (u.alive) this.grid.insert(u);
    this.applyAuras();

    for (const f of this.formations) if (f.alive) this.updateFormation(f, dt);
    for (const u of this.units) if (u.alive) this.updateUnit(u, dt);
    for (const p of this.players) {
      // Turnurile rămase în picioare după căderea castelului trag mai departe, dar nu se mai refac.
      if (p.castle.alive) {
        this.regenCastle(p, dt);
        this.updateBuilding(p.castle, dt);
      }
      for (const t of p.towers) if (t.alive) this.updateBuilding(t, dt);
    }
    for (const pr of this.projectiles) if (pr.alive) this.updateProjectile(pr, dt);

    this.separate();

    // Eroii morți altfel decât din lovituri (de exemplu, scoși direct din joc) pornesc și ei așteptarea.
    for (const u of this.units) if (!u.alive && u.kind === 'hero') this.heroDown(u);
    this.units = this.units.filter((u) => u.alive);
    this.projectiles = this.projectiles.filter((p) => p.alive);
    this.formations = this.formations.filter((f) => f.alive);
    while (this.casts.length > 0 && this.time - this.casts[0].time > CAST_SECONDS) this.casts.shift();

    const army = this.armySizes();
    for (const p of this.players) p.stats.peakArmy = Math.max(p.stats.peakArmy, army[p.slot]);
    // La fiecare castel distrus se ia o „fotografie” în plus, chiar atunci (în destroyCastle).
    if (!this.isOver && this.time >= this.nextSampleAt) this.recordSample();
  }

  // ---------------------------------------------------------------- statistici

  private earn(p: PlayerState, amount: number): void {
    p.gold += amount;
    p.stats.goldEarned += amount;
  }

  /** Aurul adus de specialitatea imperiului: cel în plus pentru ucideri, la egipteni, sau prada, la vikingi. */
  private earnBySpecialty(p: PlayerState, amount: number): void {
    if (amount <= 0 || !p.castle.alive) return;
    this.earn(p, amount);
    p.stats.specialtyGold += amount;
  }

  /** Câte unități vii are fiecare jucător pe hartă. */
  private armySizes(): number[] {
    const count = [0, 0, 0, 0];
    for (const u of this.units) if (u.alive) count[u.owner]++;
    return count;
  }

  private recordSample(): void {
    this.history.push(this.snapshot());
    this.nextSampleAt = Math.max(this.nextSampleAt, Math.floor(this.time / STATS_SAMPLE_INTERVAL + 1) * STATS_SAMPLE_INTERVAL);
  }

  /** Starea de acum a meciului, în aceeași formă ca „fotografiile” din `history`. */
  snapshot(): StatsSample {
    const army = this.armySizes();
    return {
      time: this.time,
      players: this.players.map((p) => {
        const buildings = [p.castle, ...p.towers, ...p.barracks];
        // Un jucător eliminat nu mai are apărare, chiar dacă i-au rămas turnuri în picioare (pe care le pot dărâma ceilalți).
        const hp = p.castle.alive ? buildings.reduce((sum, b) => sum + (b.alive ? b.hp : 0), 0) : 0;
        const max = buildings.reduce((sum, b) => sum + b.maxHp, 0);
        return { army: army[p.slot], kills: p.kills, goldEarned: p.stats.goldEarned, defenses: (hp / max) * 100 };
      }),
    };
  }

  // ---------------------------------------------------------------- valuri

  /** Un val: fiecare baracă își trimite grupul pe culoarul ei; pe al uneia distruse, doar când îi vine rândul. */
  private spawnWave(): void {
    const comp = waveComposition(this.wave);
    for (const player of this.players) {
      if (!player.castle.alive) continue;
      for (const b of player.barracks) {
        if (this.wavesToMiss(b) > 0) {
          b.wavesMissed++;
          continue;
        }
        b.wavesMissed = 0;
        this.spawnLaneWave(player, b, comp);
      }
    }
  }

  private spawnLaneWave(player: PlayerState, b: Barracks, comp: WaveComposition): void {
    const lane = this.laneFor(player.slot, b.lane);
    if (lane) this.spawnGroup(player, lane.route, lane.targetBase, this.waveKinds(b, comp), b.lane);
  }

  /**
   * Câte dintre valurile următoare nu mai pleacă pe culoarul unei barăci: niciunul dacă e în picioare; dacă e distrusă,
   * cele până îi vine rândul (unul din BARRACKS.ruinedWaveEvery) sau până e reclădită.
   */
  private wavesToMiss(b: Barracks): number {
    if (b.alive) return 0;
    const turn = BARRACKS.ruinedWaveEvery - 1 - b.wavesMissed;
    return b.rebuiltAt === null ? turn : Math.min(turn, Math.max(0, Math.ceil((b.rebuiltAt - this.nextWaveAt) / WAVE_INTERVAL)));
  }

  /** True cât timp un inamic e pe terenul cetății sau chiar lângă el (BASE.siegeRadius). */
  besieged(slot: number): boolean {
    const c = this.players[slot].castle;
    return this.units.some((u) => u.alive && u.owner !== slot && dist(u, c) <= BASE.siegeRadius);
  }

  /**
   * La ce distanță de centrul castelului se adună `count` unități care pleacă pe un culoar: în fața barăcii lui; dacă
   * baraca e distrusă, cetatea e asediată sau un inamic e chiar pe bucata de culoar pe care ar sta ele, în curte, lângă
   * castel (ca să-l apere, nu să apară printre inamici sau în spatele lor).
   */
  private musterDistance(slot: number, lane: number, count: number): number {
    if (!this.barracksOf(slot, lane)?.alive || this.besieged(slot)) return CASTLE_DOOR;
    const { castle, gates } = this.players[slot];
    const { dir } = gates.find((g) => g.lane === lane)!;
    const front = BARRACKS_DOOR + (count / 2 + 1) * SPAWN_SPACING;
    const end = { x: castle.x + dir.x * front, y: castle.y + dir.y * front };
    const taken = this.units.some((u) => u.alive && u.owner !== slot && distToSegment(u, castle, end) <= LANE_WIDTH / 2);
    return taken ? CASTLE_DOOR : BARRACKS_DOOR;
  }

  /** Unitățile din următorul val care pleacă pe culoarul `lane` (goală dacă nu mai vine niciunul). */
  nextWaveKinds(slot: number, lane: number): UnitKind[] {
    const b = this.barracksOf(slot, lane);
    return b && this.players[slot].castle.alive ? this.waveKinds(b, waveComposition(this.wave + this.wavesToMiss(b))) : [];
  }

  /** Peste câte secunde pleacă următorul val pe culoarul `lane`: cel mai apropiat, sau mai târziu dacă baraca e distrusă. */
  nextWaveIn(slot: number, lane: number): number {
    return this.nextWaveAt + this.wavesToMiss(this.barracksOf(slot, lane)!) * WAVE_INTERVAL - this.time;
  }

  /**
   * Drumul pe care se merge pe culoarul spre `laneTarget`, din castel. `turn`: rândul, când culoarul din mijloc se desparte
   * la stânga și la dreapta; dacă lipsește, grupul îl ia pe următorul.
   */
  private laneFor(slot: number, laneTarget: number, turn?: number): { route: number[]; targetBase: number } | null {
    if (this.players[laneTarget].castle.alive) return { route: laneRoute(slot, laneTarget), targetBase: laneTarget };
    if (laneTarget === (slot + 2) % 4) {
      // Culoarul din mijloc, cu baza opusă distrusă: din centru, valurile o iau pe rând la stânga și la dreapta.
      const sides = [(slot + 1) % 4, (slot + 3) % 4].filter((s) => this.players[s].castle.alive);
      if (sides.length > 0) {
        const side = sides[(turn ?? this.middleTurn[slot]++) % sides.length];
        return { route: [slot, CENTER_NODE, side], targetBase: side };
      }
    }
    // Culoar de pe margine spre un vecin eliminat: unitățile trec prin baza lui și merg mai departe pe margine,
    // în același sens, până la primul inamic (ruta lungă, fără scurtătură prin centru).
    const route = laneRoute(slot, laneTarget);
    const around = ringRoute(laneTarget, route[route.length - 2], (n) => this.isEnemyBase(slot, n), slot);
    if (around) return { route: [...route, ...around.slice(1)], targetBase: around[around.length - 1] };
    const targetBase = this.closestEnemyBase(slot, laneTarget);
    if (targetBase === null) return null;
    return { route: [...laneRoute(slot, laneTarget), ...shortestPath(laneTarget, targetBase).slice(1)], targetBase };
  }

  /** Unitățile unui grup de pe un culoar, de la cele din față la cele din spate. */
  private waveKinds(barracks: Barracks, comp: WaveComposition): UnitKind[] {
    const { tier, levy } = barracks.levels;
    return [
      // Tier 2 aduce o unitate grea; Tier 3 încă una (pe lângă mașina de asediu).
      // Conscription adaugă la fiecare tip câte unități au adus nivelurile lui (vezi LEVY_ORDER).
      ...Array<UnitKind>((tier >= 2 ? 2 : tier >= 1 ? 1 : 0) + levyCount(levy, 'heavy')).fill('heavy'),
      ...Array<UnitKind>(comp.melee + levyCount(levy, 'melee')).fill('melee'),
      ...Array<UnitKind>(comp.ranged + levyCount(levy, 'ranged')).fill('ranged'),
      ...Array<UnitKind>(comp.priest + levyCount(levy, 'priest')).fill('priest'),
      ...Array<UnitKind>((tier >= 2 ? 1 : 0) + levyCount(levy, 'siege')).fill('siege'),
    ];
  }

  /** Pune pe hartă un grup care iese pe culoarul `lane` și pornește pe drumul `route` (vezi musterDistance). */
  private spawnGroup(player: PlayerState, route: number[], targetBase: number, kinds: UnitKind[], lane: number): void {
    const start = this.musterDistance(player.slot, lane, kinds.length);
    const origin = CASTLE_POS[player.slot];
    const first = NODES[route[1]];
    const len = Math.hypot(first.x - origin.x, first.y - origin.y);
    const dir = { x: (first.x - origin.x) / len, y: (first.y - origin.y) / len };
    if (player.formation && kinds.length > 1) {
      this.spawnFormation(player, player.formation, route, targetBase, kinds, origin, dir, start);
      return;
    }
    const columns = start === CASTLE_DOOR ? Math.max(2, Math.ceil(kinds.length / COURTYARD_ROWS)) : 2;
    kinds.forEach((kind, i) => {
      // Unitățile grele și cei de corp la corp merg în față, arcașii, preoții și mașinile de asediu în spate.
      const row = Math.floor(i / columns);
      const ahead = start + (kinds.length / columns - row) * SPAWN_SPACING;
      const offset = (i % 2 === 0 ? -1 : 1) * this.rng.range(3, 16);
      const side = columns > 2 ? ((i % columns) - (columns - 1) / 2) * SPAWN_SPACING : offset;
      const u = this.createUnit(player.slot, kind, origin.x + dir.x * ahead - dir.y * side, origin.y + dir.y * ahead + dir.x * side);
      u.targetBase = targetBase;
      u.path = route.slice(1).map((n) => NODES[n]);
      u.segmentStart = origin;
      u.laneOffset = offset;
    });
  }

  /** Un grup care pleacă în formație (vezi formationRanks pentru forma fiecărei formații). */
  private spawnFormation(player: PlayerState, type: FormationId, route: number[], targetBase: number, kinds: UnitKind[], origin: Vec, dir: Vec, start: number): void {
    const ranks = formationRanks(type, kinds);
    // În curte încap doar câteva rânduri: cei din spate se adună în fața castelului și își iau locul după ce pleacă primii.
    const room = start === CASTLE_DOOR ? COURTYARD_ROWS * SPAWN_SPACING : Infinity;
    const depth = Math.min(room, Math.max(...ranks.map((r) => r.back)));
    const f: Formation = {
      id: this.nextUnitId++,
      owner: player.slot,
      type,
      x: origin.x + dir.x * (start + depth),
      y: origin.y + dir.y * (start + depth),
      radius: 0,
      targetBase,
      path: route.slice(1).map((n) => NODES[n]),
      waypoint: 0,
      segmentStart: origin,
      laneOffset: 0,
      heading: Math.atan2(dir.y, dir.x),
      members: [],
      regroupTime: 0,
      fighting: false,
      chargeUntil: 0,
      alive: true,
    };
    kinds.forEach((kind, i) => {
      const pos = this.rankPosition(f, { back: Math.min(depth, ranks[i].back), side: ranks[i].side });
      const u = this.createUnit(player.slot, kind, pos.x, pos.y);
      u.targetBase = targetBase;
      u.path = f.path;
      u.segmentStart = origin;
      u.formation = f;
      u.rank = ranks[i];
      f.members.push(u);
    });
    this.formations.push(f);
  }

  /** Locul unui soldat în formație, pe hartă. */
  private rankPosition(f: Formation, rank: Rank): Vec {
    const fx = Math.cos(f.heading);
    const fy = Math.sin(f.heading);
    return { x: f.x - fx * rank.back - fy * rank.side, y: f.y - fy * rank.back + fx * rank.side };
  }

  /**
   * Pune o singură unitate pe hartă, la poziția dată; își alege singură drumul, de pe culoarul cel mai apropiat.
   * (Folosit de teste; valurile normale trec prin spawnGroup.)
   */
  spawnUnit(slot: number, kind: UnitKind, x: number, y: number): Unit {
    const u = this.createUnit(slot, kind, x, y);
    this.replan(u);
    return u;
  }

  private createUnit(slot: number, kind: UnitKind, x: number, y: number): Unit {
    // Toți jucătorii (oameni sau calculator) au exact statisticile civilizației lor: un singur nivel de dificultate.
    const stats = this.players[slot].civ.units[kind];
    // Eroul vine cu viața nivelului la care a ajuns jucătorul.
    const maxHp = kind === 'hero' ? stats.hp * heroHpFactor(this.players[slot].heroLevel) : stats.hp;
    const u: Unit = {
      isBuilding: false,
      id: this.nextUnitId++,
      owner: slot,
      kind,
      stats,
      x,
      y,
      hp: maxHp,
      maxHp,
      radius: stats.radius,
      alive: true,
      cooldown: this.rng.range(0, stats.attackCooldown),
      retargetIn: this.rng.range(0, RETARGET_INTERVAL),
      target: null,
      targetBase: slot,
      path: [],
      waypoint: 0,
      segmentStart: { x, y },
      laneOffset: 0,
      attackFlash: 0,
      buffs: [],
      aura: null,
      abilityReadyAt: kind === 'hero' ? [this.time + HERO.firstCast, this.time + HERO.firstCast] : [],
      formation: null,
      rank: { back: 0, side: 0 },
    };
    this.players[slot].stats.unitsTrained[kind]++;
    this.units.push(u);
    return u;
  }

  // ---------------------------------------------------------------- unități

  private updateUnit(u: Unit, dt: number): void {
    u.cooldown -= dt;
    u.attackFlash = Math.max(0, u.attackFlash - dt);
    u.retargetIn -= dt;
    if (u.buffs.length > 0) u.buffs = u.buffs.filter((b) => b.until > this.time);
    if (u.kind === 'hero') {
      u.hp = Math.min(u.maxHp, u.hp + HERO.regen * (u.maxHp / u.stats.hp) * dt);
      if (u.retargetIn <= 0) this.updateHeroAbilities(u);
      if (!u.alive) return;
    }
    const spell = u.stats.spell;
    if (spell?.type === 'heal' && u.cooldown <= 0) this.castHeal(u, spell);
    this.stayOnRuinedLane(u);

    const aggro = isRangedKind(u.kind) ? u.stats.range + RANGED_AGGRO_EXTRA : MELEE_AGGRO;

    // Cum gândește o unitate, în ordinea priorităților:
    // 1. cel mai apropiat inamic (unitate sau castel) pe care îl vede: merge la el și îl atacă;
    // 2. dacă nu vede pe nimeni, dar urmărea deja pe cineva care n-a fugit prea departe, continuă urmărirea;
    // 3. altfel merge pe culoarul ei și atacă primul inamic care îi iese în cale.
    //    Dacă urmărirea a dus-o pe alt culoar, continuă pe culoarul unde a ajuns (vezi followPath).
    const leash = LEASH_FACTOR * (u.formation ? FORMATIONS[u.formation.type].leash : 1);
    // Ținta e păstrată și dacă e mai departe, cât timp formația lui luptă (se ajută între ei).
    const helping = u.formation?.fighting && u.formation.members.some((m) => m !== u && m.target === u.target);
    if (u.target && (!u.target.alive || (!helping && this.gap(u, u.target) > aggro * leash))) u.target = null;
    if (u.retargetIn <= 0) {
      u.retargetIn = RETARGET_INTERVAL;
      const old = u.target;
      u.target = this.findTarget(u, aggro) ?? (old?.alive && this.canEngage(u, old, this.gap(u, old)) ? old : null);
    }

    // În formație: când formația dă de inamici, toți soldații ei intră în luptă (formația se sparge),
    // atacând cel mai apropiat inamic cu care se luptă deja tovarășii lor. Se reface după luptă (updateFormation).
    if (!u.target && u.formation?.fighting) u.target = this.formationTarget(u, u.formation);

    const t = u.target;
    if (t && u.formation && !u.formation.fighting) {
      // Formația merge mai departe (inamicul nu e la îndemână, de exemplu peste câmp, pe alt culoar):
      // arcașii trag din mers dacă au ținta în rază, dar nimeni nu se oprește și nu iese din rânduri după ea.
      if (this.gap(u, t) <= u.stats.range && u.cooldown <= 0) this.attack(u, t);
      this.keepRank(u, u.formation, dt);
      return;
    }
    if (t) {
      const gap = this.gap(u, t);
      if (gap <= u.stats.range) {
        if (u.cooldown <= 0) this.attack(u, t);
      } else {
        this.walkTo(u, t.x, t.y, u.stats.speed, dt);
      }
      return;
    }

    if (u.formation) {
      // Formația luptă, dar de aici nu se vede drum drept până la inamicii tovarășilor (de exemplu, lupta e după colț,
      // iar linia dreaptă trece peste iarbă): merge spre ei pe culoar, prin colț, în loc să stea pe loc.
      const via = u.formation.fighting ? this.fightApproach(u, u.formation) : null;
      if (via) this.walkTo(u, via.x, via.y, u.stats.speed, dt);
      // Altfel își ține locul în rânduri (merge cu viteza lui până acolo).
      else this.keepRank(u, u.formation, dt);
      return;
    }

    this.followPath(u, u.stats.speed, dt);
  }

  // ---------------------------------------------------------------- formații

  private updateFormation(f: Formation, dt: number): void {
    // Fiecare soldat ține doar de formația cu care a ieșit din castel: oricât s-ar îndepărta în luptă
    // (sau oricât de aproape ar trece de alte formații), se întoarce la locul lui din ea (vezi keepRank).
    f.members = f.members.filter((m) => m.alive && m.formation === f);
    // Mașinile de asediu merg la urmă, în ritmul lor: formația nu le așteaptă și nu se oprește pentru ele
    // (zidul de scuturi doar merge cu pasul lor cât le are). Dacă au rămas doar mașini de asediu, formația merge cu pasul lor.
    const def = FORMATIONS[f.type];
    const soldiers = f.members.filter((m) => m.kind !== 'siege');
    const marchers = soldiers.length > 0 ? soldiers : f.members;
    const siege = f.members.filter((m) => m.kind === 'siege');
    // Formația se termină când nu mai are pe nimeni, sau când a ajuns la o cetate inamică (asaltul se dă liber).
    const atFortress = this.players.some((p) => p.slot !== f.owner && p.castle.alive && dist(f, p.castle) < ASSAULT_DISTANCE);
    if (f.members.length === 0 || atFortress) {
      for (const m of f.members) this.leaveFormation(m);
      f.alive = false;
      return;
    }

    // Formația se oprește să lupte doar când un soldat (nu o mașină de asediu) de pe drumul ei are un inamic la care
    // se poate ajunge pe jos: un inamic de peste câmp, de pe alt culoar, nu o oprește (arcașii trag în el din mers),
    // și nici un soldat care, urmărind inamici, a ajuns pe alt culoar (formația nu stă după el; el se întoarce după luptă).
    const fighting = soldiers.some(
      (m) => m.target !== null && m.target.alive && !this.offFormationRoute(m, f) && this.walkLineClear(m, m.target),
    );
    if (fighting && !f.fighting && def.chargeSeconds) f.chargeUntil = this.time + def.chargeSeconds;
    if (!fighting && f.fighting) {
      // Formația se reface după luptă fără mașinile de asediu: ele merg de acum pe cont propriu.
      for (const m of siege) this.leaveFormation(m);
      f.members = f.members.filter((m) => m.formation === f);
      // Se reface acolo unde a ajuns lupta (dacă lupta a dus-o înainte pe culoar), ca soldații să nu se întoarcă din drum.
      this.advanceToFight(f, soldiers);
    }
    f.fighting = fighting;
    let lag = 0;
    const { castle, barracks } = this.players[f.owner];
    const ownBuildings = [castle, ...barracks].filter((b) => b.alive);
    for (const m of marchers) {
      const pos = this.rankPosition(f, m.rank);
      // Când formația iese din curte, unele locuri ajung o clipă chiar în castel sau în baracă: pe soldații aceia nu-i așteaptă.
      if (ownBuildings.some((b) => dist(b, pos) < b.radius + m.radius)) continue;
      lag = Math.max(lag, Math.hypot(pos.x - m.x, pos.y - m.y));
    }
    // Așteaptă soldații rămași în urmă (cu histerezis), dar nu la nesfârșit.
    if (fighting || lag < REGROUP_DONE) f.regroupTime = 0;
    else if (lag > REGROUP_LAG || f.regroupTime > 0) f.regroupTime += dt;
    const regrouping = f.regroupTime > 0 && f.regroupTime < REGROUP_MAX_WAIT;

    if (!fighting && !regrouping) {
      const before = { x: f.x, y: f.y };
      const stillSiege = f.members.filter((m) => m.kind === 'siege');
      const pace =
        def.waitsForSiege && stillSiege.length > 0 && soldiers.length > 0
          ? Math.min(...stillSiege.map((m) => m.stats.speed))
          : def.pace(marchers.map((m) => m.stats.speed));
      this.followPath(f, pace, dt);
      // Formația se întoarce lin spre direcția în care merge.
      const wp = f.path[f.waypoint];
      if (wp && Math.hypot(wp.x - f.x, wp.y - f.y) > 1 && (f.x !== before.x || f.y !== before.y)) {
        const diff = Math.atan2(Math.sin(Math.atan2(wp.y - f.y, wp.x - f.x) - f.heading), Math.cos(Math.atan2(wp.y - f.y, wp.x - f.x) - f.heading));
        f.heading += Math.sign(diff) * Math.min(Math.abs(diff), TURN_RATE * dt);
      }
    }
    for (const m of f.members) {
      m.targetBase = f.targetBase;
      m.path = f.path;
      m.waypoint = f.waypoint;
      m.segmentStart = f.segmentStart;
    }
  }

  /**
   * Mută punctul de conducere înainte pe drum, până în dreptul mijlocului grupului (niciodată înapoi).
   * Dacă lupta a dus grupul după cotitură (pe segmentul următor al drumului), formația se reface acolo,
   * cu fața pe noul culoar, ca soldații să nu se mai întoarcă la colț.
   */
  private advanceToFight(f: Formation, soldiers: Unit[]): void {
    if (!f.path[f.waypoint] || soldiers.length === 0) return;
    const c = {
      x: soldiers.reduce((sum, m) => sum + m.x, 0) / soldiers.length,
      y: soldiers.reduce((sum, m) => sum + m.y, 0) / soldiers.length,
    };
    // Segmentul de drum (cel curent sau unul de după el, dar nu cel care intră pe terenul unei cetăți) cel mai apropiat de grup.
    let seg = 0;
    let segDist = distToSegment(c, f.segmentStart, f.path[f.waypoint]);
    for (let k = 1; f.waypoint + k < f.path.length - 1; k++) {
      const d = distToSegment(c, f.path[f.waypoint + k - 1], f.path[f.waypoint + k]);
      if (d < segDist) {
        segDist = d;
        seg = k;
      }
    }
    const a = seg === 0 ? f.segmentStart : f.path[f.waypoint + seg - 1];
    const b = f.path[f.waypoint + seg];
    const sx = b.x - a.x;
    const sy = b.y - a.y;
    const len2 = sx * sx + sy * sy;
    if (len2 < 1) return;
    const along = (p: { x: number; y: number }) => ((p.x - a.x) * sx + (p.y - a.y) * sy) / len2;
    // Punctul de conducere e în fața grupului: adunăm adâncimea formației la mijlocul ei.
    const depth = Math.max(0, ...soldiers.map((m) => m.rank.back)) / 2 / Math.sqrt(len2);
    const target = Math.min(1, along(c) + depth);
    if (seg === 0) {
      if (target <= along(f)) return;
    } else {
      f.waypoint += seg;
      f.segmentStart = a;
      f.heading = Math.atan2(sy, sx);
    }
    f.x = a.x + sx * Math.max(0, target);
    f.y = a.y + sy * Math.max(0, target);
  }

  /** Cel mai apropiat inamic cu care se luptă deja cineva din formație (null dacă nu e niciunul la care poate ajunge). */
  private formationTarget(u: Unit, f: Formation): Target | null {
    let best: Target | null = null;
    let bestGap = Infinity;
    for (const m of f.members) {
      const t = m.target;
      if (!t || !t.alive || m === u) continue;
      const g = this.gap(u, t);
      if (g < bestGap && this.canEngage(u, t, g)) {
        bestGap = g;
        best = t;
      }
    }
    return best;
  }

  /**
   * Când formația luptă și soldatul nu poate merge în linie dreaptă la niciun inamic al tovarășilor lui
   * (de exemplu, lupta e pe culoarul de după colț sau pe alt culoar al cetății lui), întoarce colțul (sau centrul)
   * de pe drumul formației ori gura culoarului pe care se luptă; null dacă nu e cazul.
   */
  private fightApproach(u: Unit, f: Formation): Vec | null {
    let foe: Target | null = null;
    let best = Infinity;
    for (const m of f.members) {
      const t = m.target;
      if (!t || !t.alive || m === u) continue;
      const d = dist(u, t);
      if (d < best) {
        best = d;
        foe = t;
      }
    }
    if (!foe) return null;
    let via: Vec | null = null;
    let viaLen = Infinity;
    // Doar colțurile și centrul (nu castelele, unde castelul însuși stă în drum)...
    const corners = [f.segmentStart, ...f.path.slice(f.waypoint, f.waypoint + 2)].filter((n) => NODES.indexOf(n) >= 4);
    // ...și, din cetatea proprie, locurile unde culoarele ei ies din cetate: cine e la altă poartă trece prin cetate la luptă.
    const { castle, gates } = this.players[u.owner];
    const atHome = castle.alive && dist(u, castle) <= BASE.groundRadius;
    const exits = atHome ? gates.map((g) => ({ x: castle.x + g.dir.x * BASE.groundRadius, y: castle.y + g.dir.y * BASE.groundRadius })) : [];
    for (const n of [...corners, ...exits]) {
      if (dist(u, n) <= WAYPOINT_REACHED) continue;
      if (!this.walkLineClear(u, { x: n.x, y: n.y, radius: 0 })) continue;
      if (!this.walkLineClear(n, foe)) continue;
      const len = dist(u, n) + dist(n, foe);
      if (len < viaLen) {
        viaLen = len;
        via = n;
      }
    }
    return via;
  }

  /** True dacă unitatea e departe de drumul formației (de la segmentul curent până la ținta ei), adică pe alt culoar. */
  private offFormationRoute(u: Unit, f: Formation): boolean {
    const route = [f.segmentStart, ...f.path.slice(f.waypoint)];
    for (let i = 1; i < route.length; i++) if (distToSegment(u, route[i - 1], route[i]) <= OFF_ROUTE) return false;
    return true;
  }

  /**
   * Unitatea iese din formație și merge mai departe pe cont propriu, pe drumul formației: pe culoare (prin colțurile
   * prin care a trecut formația, dacă a rămas în urmă) până la următorul ei punct de trecere, apoi mai departe pe același drum.
   */
  private leaveFormation(u: Unit): void {
    const f = u.formation;
    u.formation = null;
    u.laneOffset = 0;
    this.rankStuck.delete(u);
    const path = f ? this.pathToFormationRoute(u, f) : null;
    u.path = path ?? [];
    u.waypoint = 0;
    u.segmentStart = { x: u.x, y: u.y };
    if (!this.players[u.targetBase].castle.alive || u.path.length === 0) this.replan(u);
  }

  /**
   * Drumul pe culoare de la unitate până la următorul punct de trecere al formației, apoi mai departe pe drumul ei
   * (null dacă nu există). Pornește de la capătul potrivit al culoarului pe care se află unitatea.
   */
  private pathToFormationRoute(u: Unit, f: Formation): Vec[] | null {
    const next = NODES.indexOf(f.path[f.waypoint]);
    if (next < 0) return null;
    let edge = LANE_EDGES[0];
    let edgeDist = Infinity;
    for (const e of LANE_EDGES) {
      const d = distToSegment(u, NODES[e[0]], NODES[e[1]]);
      if (d < edgeDist) {
        edgeDist = d;
        edge = e;
      }
    }
    let best: number[] | null = null;
    let bestLen = Infinity;
    for (const end of edge) {
      const nodes = shortestPath(end, next);
      if (nodes.length === 0) continue;
      const len = dist(u, NODES[end]) + pathLength(nodes);
      if (len < bestLen) {
        bestLen = len;
        best = nodes;
      }
    }
    return best ? [...best.map((n) => NODES[n]), ...f.path.slice(f.waypoint + 1)] : null;
  }

  /**
   * Merge spre locul lui din formație. Dacă drumul drept până acolo trece peste iarbă (după o cotitură),
   * trece întâi prin cotitura prin care a trecut formația. Dacă nici până la cotitură nu are drum drept (de exemplu,
   * a urmărit inamici pe alt culoar), sau stă de câteva secunde pe loc departe de locul lui, iese din formație
   * și merge mai departe singur, pe culoare, pe drumul ei.
   */
  private keepRank(u: Unit, f: Formation, dt: number): void {
    const pos = this.rankPosition(f, u.rank);
    let to: Vec = pos;
    if (dist(u, pos) > 15 && !this.walkLineClear(u, { x: pos.x, y: pos.y, radius: 0 })) {
      const corner = NODES.includes(f.segmentStart) ? f.segmentStart : f.waypoint > 0 ? f.path[f.waypoint - 1] : null;
      if (!corner || !this.walkLineClear(u, { x: corner.x, y: corner.y, radius: 0 })) {
        this.leaveFormation(u);
        return;
      }
      // La un castel în picioare, „ajuns” înseamnă lângă el (prin mijloc nu se poate trece).
      const castle = CASTLE_POS.indexOf(corner);
      const reach = WAYPOINT_REACHED + (castle >= 0 && this.players[castle].castle.alive ? CASTLE.radius + u.radius : 0);
      if (dist(u, corner) > reach) to = corner;
    }
    this.walkTo(u, to.x, to.y, u.stats.speed, dt);
    // Stă pe loc departe de locul lui (lipit de un turn, de marginea culoarului...): după câteva secunde iese din formație.
    if (dist(u, pos) < RANK_LOST_DISTANCE) {
      this.rankStuck.delete(u);
      return;
    }
    const at = this.rankStuck.get(u);
    if (!at || dist(u, at) > 8) this.rankStuck.set(u, { x: u.x, y: u.y, since: this.time });
    else if (this.time - at.since > RANK_LOST_SECONDS) this.leaveFormation(u);
  }

  private followPath(u: Walker, speed: number, dt: number): void {
    if (!this.players[u.targetBase].castle.alive || this.isOffRoute(u)) this.replan(u);
    const wp = u.path[u.waypoint];
    if (!wp) return;
    const sx = wp.x - u.segmentStart.x;
    const sy = wp.y - u.segmentStart.y;
    const sl = Math.hypot(sx, sy) || 1;
    // Ținta e punctul de trecere, deplasat lateral cu laneOffset (perpendicular pe direcția culoarului).
    const isLast = u.waypoint === u.path.length - 1;
    const tx = wp.x + (isLast ? 0 : (-sy / sl) * u.laneOffset);
    const ty = wp.y + (isLast ? 0 : (sx / sl) * u.laneOffset);
    // Prin dreptul unui castel în picioare nu se poate trece prin mijloc: ajunge să-l ocolească pe la margine.
    const castle = CASTLE_POS.indexOf(wp);
    const reach = WAYPOINT_REACHED + (castle >= 0 && this.players[castle].castle.alive ? CASTLE.radius + u.radius : 0);
    if (!isLast && Math.hypot(tx - u.x, ty - u.y) < reach) {
      u.segmentStart = wp;
      u.waypoint++;
      return;
    }
    const around = isLast ? null : this.aroundCastle(u, tx, ty);
    this.walkTo(u, around?.x ?? tx, around?.y ?? ty, speed, dt);
  }

  /**
   * Dacă drumul drept spre (tx, ty) trece prin corpul unui castel în picioare (de exemplu pe lângă castelul propriu
   * sau al unui aliat), întoarce un punct pe lângă castel, ca unitatea să-l ocolească în loc să se blocheze în el.
   */
  private aroundCastle(u: Walker, tx: number, ty: number): Vec | null {
    for (const p of this.players) {
      const via = p.castle.alive ? sidestep(u, p.castle, tx, ty, 4, 1.2) : null;
      if (via) return via;
    }
    return null;
  }

  /**
   * La fel pentru barăcile și turnurile în picioare. Dacă pe partea pe care e deja unitatea vine zidul (la turnurile din
   * spate, unde se termină el), le ocolește pe cealaltă. Clădirea atacată, aflată chiar la (tx, ty), nu se ocolește.
   */
  private aroundGates(u: Vec & { radius: number }, tx: number, ty: number): Vec | null {
    for (const p of this.players) {
      if (dist(u, p.castle) > BASE.groundRadius + BARRACKS.radius) continue;
      for (const b of [...p.barracks, ...p.towers]) {
        if (!b.alive || (b.x === tx && b.y === ty)) continue;
        const via = sidestep(u, b, tx, ty, 2, 1.05);
        if (via) return onWalkableGround(via) ? via : { x: 2 * b.x - via.x, y: 2 * b.y - via.y };
      }
    }
    return null;
  }

  /** Merge spre un punct, ocolind barăcile și turnurile din drum (punctul de conducere al unei formații nu are corp, trece drept). */
  private walkTo(u: Vec & { radius: number }, tx: number, ty: number, speed: number, dt: number): void {
    const via = u.radius > 0 ? this.aroundGates(u, tx, ty) : null;
    this.moveToward(u, via?.x ?? tx, via?.y ?? ty, speed, dt);
  }

  /**
   * O unitate care a ajuns, urmărind inamici, pe alt culoar al cetății ei, unde baraca e distrusă, rămâne acolo: iese din
   * formație, dacă e într-una, și merge până la capătul culoarului, în loc să se întoarcă pe drumul ei. Altfel, culoarul
   * rămas cu valuri rare ar fi gol și după ce a fost apărat de ceilalți.
   */
  private stayOnRuinedLane(u: Unit): void {
    const { slot, castle, barracks } = this.players[u.owner];
    if (!castle.alive) return;
    const endOf = (b: Barracks) => NODES[laneRoute(slot, b.lane)[1]];
    const b = barracks.find((x) => !x.alive && distToSegment(u, x, endOf(x)) <= GATE_WIDTH / 2);
    // Dacă drumul ei trece, sau tocmai a trecut, prin capătul culoarului, e deja pe al ei (poate doar în urma formației).
    if (!b || u.segmentStart === endOf(b) || u.path.includes(endOf(b))) return;
    const to = this.laneFor(slot, b.lane, u.id);
    if (!to) return;
    if (u.formation) u.laneOffset = 0;
    u.formation = null;
    this.rankStuck.delete(u);
    u.targetBase = to.targetBase;
    u.path = to.route.slice(1).map((n) => NODES[n]);
    u.waypoint = 0;
    u.segmentStart = CASTLE_POS[slot];
  }

  /** True dacă unitatea a ajuns departe de drumul ei (de exemplu, urmărind un inamic pe alt culoar). */
  private isOffRoute(u: Walker): boolean {
    const wp = u.path[u.waypoint];
    return wp !== undefined && distToSegment(u, u.segmentStart, wp) > OFF_ROUTE;
  }

  /**
   * Alege un drum nou, de unde se află unitatea acum: pe culoarul cel mai apropiat de ea,
   * spre cea mai apropiată bază inamică încă în picioare (măsurat pe culoare).
   * Așa, o unitate care a urmărit un inamic pe alt culoar continuă lupta acolo, în loc să se întoarcă:
   * dacă a intrat pe culoar dintr-un nod al vechiului ei drum, merge mai departe spre capătul celălalt
   * (chiar dacă acolo e o bază distrusă), fără să mai treacă înapoi pe același culoar.
   */
  private replan(u: Walker): void {
    // Baza spre care mergea a căzut, dar unitatea e încă pe drumul ei: merge mai departe pe același culoar
    // (prin baza distrusă, spre următorul inamic), fără să se întoarcă pe unde a venit.
    const next = u.path[u.waypoint];
    const nextNode = next ? NODES.indexOf(next) : -1;
    if (nextNode >= 0 && !this.isOffRoute(u)) {
      const from = NODES.indexOf(u.segmentStart);
      const prev = from >= 0 ? from : u.waypoint > 0 ? NODES.indexOf(u.path[u.waypoint - 1]) : -1;
      // Pe marginea hărții, merge mai departe în același sens (ruta lungă); altfel, pe cel mai scurt drum înainte.
      const ring = prev >= 0 ? ringRoute(nextNode, prev, (n) => this.isEnemyBase(u.owner, n), u.owner) : null;
      const ahead = ring ?? this.bestRoute(u, [nextNode], prev >= 0 ? [prev, nextNode] : undefined);
      if (ahead) {
        u.targetBase = ahead[ahead.length - 1];
        u.path = ahead.map((n) => NODES[n]);
        u.waypoint = 0;
        return;
      }
    }
    let edge = LANE_EDGES[0];
    let edgeDist = Infinity;
    for (const e of LANE_EDGES) {
      const d = distToSegment(u, NODES[e[0]], NODES[e[1]]);
      if (d < edgeDist) {
        edgeDist = d;
        edge = e;
      }
    }
    const oldNodes = [u.segmentStart, ...u.path].map((p) => NODES.indexOf(p)).filter((n) => n >= 0);
    const cameFrom = edge.filter((n) => oldNodes.includes(n));
    const ahead = edge.find((n) => !cameFrom.includes(n));
    const forward = cameFrom.length === 1 && ahead !== undefined && ahead !== u.owner;
    const ring = forward ? ringRoute(ahead, cameFrom[0], (n) => this.isEnemyBase(u.owner, n), u.owner) : null;
    const best = ring ?? ((forward && this.bestRoute(u, [ahead], edge)) || this.bestRoute(u, edge));
    u.waypoint = 0;
    u.segmentStart = { x: u.x, y: u.y };
    if (!best) {
      u.path = [];
      return;
    }
    u.targetBase = best[best.length - 1];
    u.path = best.map((n) => NODES[n]);
  }

  /** Cel mai scurt drum de la unitate, prin unul din nodurile `starts`, spre o bază inamică încă în picioare. */
  private bestRoute(u: Walker, starts: number[], avoid?: [number, number]): number[] | null {
    let best: number[] | null = null;
    let bestLen = Infinity;
    for (const end of starts) {
      for (const p of this.players) {
        if (p.slot === u.owner || !p.castle.alive) continue;
        const nodes = shortestPath(end, p.slot, avoid);
        if (nodes.length === 0) continue;
        // La egalitate (de exemplu din centru, spre doi vecini la fel de departe), unitățile se împart după id.
        const len = dist(u, NODES[end]) + pathLength(nodes) + ((p.slot + u.id) % 4) * 0.01;
        if (len < bestLen) {
          bestLen = len;
          best = nodes;
        }
      }
    }
    return best;
  }

  /** True dacă nodul e baza unui inamic încă în picioare. */
  private isEnemyBase(owner: number, node: number): boolean {
    return node < 4 && node !== owner && this.players[node].castle.alive;
  }

  /** Cea mai apropiată bază inamică încă în viață, măsurată pe culoare de la nodul dat. */
  private closestEnemyBase(owner: number, fromNode: number): number | null {
    let best: number | null = null;
    let bestLen = Infinity;
    for (const p of this.players) {
      if (p.slot === owner || !p.castle.alive) continue;
      const len = pathLength(shortestPath(fromNode, p.slot));
      if (len < bestLen) {
        bestLen = len;
        best = p.slot;
      }
    }
    return best;
  }

  /**
   * Cel mai apropiat inamic pe care îl vede unitatea (unitate sau clădire, după distanța dintre margini)
   * și la care poate ajunge: unitățile nu calcă pe iarbă, deci un inamic de pe alt culoar
   * (peste iarbă) e ignorat, dacă nu e deja în raza de tragere.
   * Excepție: mașinile de asediu trag în clădiri de câte ori au una în rază, fiindcă pentru asta există.
   * Clădirile unei cetăți se atacă pe rând (vezi attackable). Cine a ajuns pe terenul cetății vede toate clădirile care
   * pot fi atacate, oricât de departe, ca să nu stea degeaba lângă un castel încă apărat.
   * Turnurile rămase în picioare ale unui jucător eliminat sunt și ele ținte (aduc aur celui care le dărâmă).
   */
  private findTarget(u: Unit, aggro: number): Target | null {
    const buildings: { t: Target; g: number }[] = [];
    for (const p of this.players) {
      if (p.slot === u.owner) continue;
      const inside = p.castle.alive && dist(u, p.castle) <= BASE.groundRadius;
      for (const b of [...p.towers, ...p.barracks, p.castle]) {
        const g = this.gap(u, b);
        if ((inside || g <= aggro) && this.attackable(b)) buildings.push({ t: b, g });
      }
    }
    const byGap = (a: { g: number }, b: { g: number }) => a.g - b.g;
    if (u.kind === 'siege') {
      for (const c of buildings.sort(byGap)) if (this.canEngage(u, c.t, c.g)) return c.t;
    }
    const all = buildings;
    this.grid.query(u.x, u.y, aggro + 25, (o) => {
      if (o.owner === u.owner || !o.alive) return;
      const g = this.gap(u, o);
      if (g <= aggro) all.push({ t: o, g });
    });
    for (const c of all.sort(byGap)) if (this.canEngage(u, c.t, c.g)) return c.t;
    return null;
  }

  /**
   * True dacă unitatea poate lovi ținta: e deja în raza ei de tragere, sau poate merge până la ea.
   * O clădire apărată de altele nu poate fi lovită (de exemplu castelul, după ce o baracă a fost reclădită).
   */
  private canEngage(u: Unit, t: Target, gap: number): boolean {
    if (t.isBuilding && !this.attackable(t)) return false;
    if (isRangedKind(u.kind) && gap <= u.stats.range) return true;
    return this.walkLineClear(u, t);
  }

  /** True dacă drumul în linie dreaptă de la `from` până la marginea țintei rămâne pe teren de mers. */
  private walkLineClear(from: Vec, t: { x: number; y: number; radius: number }): boolean {
    const d = dist(from, t);
    const len = Math.max(0, d - t.radius);
    const steps = Math.ceil(len / 8);
    for (let i = 1; i <= steps; i++) {
      const k = (i / steps) * (len / (d || 1));
      if (!onWalkableGround({ x: from.x + (t.x - from.x) * k, y: from.y + (t.y - from.y) * k })) return false;
    }
    return true;
  }

  private moveToward(u: { x: number; y: number }, tx: number, ty: number, speed: number, dt: number): void {
    const dx = tx - u.x;
    const dy = ty - u.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.001) return;
    const stepLen = Math.min(d, speed * dt);
    u.x += (dx / d) * stepLen;
    u.y += (dy / d) * stepLen;
  }

  /** După un atac sau o vrajă: așteptarea până la următoarea și, pentru grafică, gestul unității. */
  private startCooldown(u: Unit): void {
    u.cooldown = u.stats.attackCooldown / this.mods(u).attackSpeed;
    u.attackFlash = 0.12;
  }

  private attack(u: Unit, t: Target): void {
    const spell = u.stats.spell;
    // Preoții care vindecă stau în spatele armatei, ca arcașii, dar nu atacă (vezi castHeal).
    if (spell?.type === 'heal') return;
    this.startCooldown(u);
    const buildingMult = u.stats.buildingMult ?? BUILDING_DAMAGE_BY_CLASS[u.stats.unitClass];
    if (spell) {
      this.castAttackSpell(u, t, spell, buildingMult);
    } else if (!isRangedKind(u.kind)) {
      this.dealDamage(t, this.unitDamage(u), u.owner, buildingMult, u.stats.unitClass, false, u);
    } else {
      this.projectiles.push({
        id: this.nextProjectileId++,
        owner: u.owner,
        x: u.x,
        y: u.y,
        originX: u.x,
        originY: u.y,
        target: t,
        damage: this.unitDamage(u),
        attackerClass: u.stats.unitClass,
        buildingMult,
        source: 'unit',
        visual: u.kind === 'siege' ? 'stone' : 'arrow',
        alive: true,
      });
    }
  }

  // ---------------------------------------------------------------- castele și proiectile

  /** Viața refăcută pe secundă de castel, din „Fortify Castle” (0 fără upgrade). */
  castleRegen(slot: number): number {
    return EFFECTS.fortifyRegenPerLevel * this.players[slot].levels.fortify;
  }

  /** Viața refăcută pe secundă de fiecare turn și baracă, din „Fortify Castle” (0 fără upgrade). */
  towerRegen(slot: number): number {
    return EFFECTS.fortifyTowerRegenPerLevel * this.players[slot].levels.fortify;
  }

  /** Regenerarea din „Fortify Castle”: castelul, turnurile și barăcile încă în picioare. */
  private regenCastle(p: PlayerState, dt: number): void {
    const heal = (b: Building, perSecond: number) => {
      if (b.hp < b.maxHp) b.hp = Math.min(b.maxHp, b.hp + perSecond * dt);
    };
    heal(p.castle, this.castleRegen(p.slot));
    const towerRegen = this.towerRegen(p.slot);
    for (const b of [...p.towers, ...p.barracks]) if (b.alive) heal(b, towerRegen);
  }

  private updateBuilding(b: Castle | Tower, dt: number): void {
    b.cooldown -= dt;
    if (b.cooldown > 0) return;
    const range = b.type === 'castle' ? CASTLE.range : TOWER.range;
    let best: Unit | null = null;
    let bestGap = range;
    this.grid.query(b.x, b.y, range + b.radius + 10, (o) => {
      if (o.owner === b.owner || !o.alive) return;
      const g = this.gap(b, o);
      if (g < bestGap) {
        bestGap = g;
        best = o;
      }
    });
    if (best) {
      b.cooldown = b.type === 'castle' ? CASTLE.attackCooldown : TOWER.attackCooldown;
      this.projectiles.push({
        id: this.nextProjectileId++,
        owner: b.owner,
        x: b.x,
        y: b.y,
        originX: b.x,
        originY: b.y,
        target: best,
        damage: this.buildingDamage(b),
        attackerClass: null,
        buildingMult: 1,
        source: b.type,
        visual: b.type === 'castle' ? 'stone' : 'arrow',
        alive: true,
      });
    }
  }

  private updateProjectile(p: Projectile, dt: number): void {
    if (!p.target.alive) {
      p.alive = false;
      return;
    }
    const dx = p.target.x - p.x;
    const dy = p.target.y - p.y;
    const d = Math.hypot(dx, dy);
    const stepLen = PROJECTILE_SPEED * dt;
    if (d <= stepLen + p.target.radius * 0.5) {
      p.alive = false;
      // Săgețile se opresc în parte în scuturile mari ale romanilor (specialitatea lor); pietrele, nu.
      const { civ, levels } = this.players[p.target.owner];
      const shield = p.visual === 'arrow' && !p.target.isBuilding ? arrowDamageTaken(civ, levels) : 1;
      this.dealDamage(p.target, p.damage * shield, p.owner, p.buildingMult, p.attackerClass);
      return;
    }
    p.x += (dx / d) * stepLen;
    p.y += (dy / d) * stepLen;
  }

  /** Reducerea daunelor prin armură, ca în Warcraft 3: fiecare punct de armură ≈ 6% mai puține daune. */
  static armorMultiplier(armor: number): number {
    return 1 - (armor * 0.06) / (1 + armor * 0.06);
  }

  /** Multiplicatorul total de daune pentru un atac: counter-ul între clase, sau bonusul împotriva clădirilor. */
  static damageMultiplier(attackerClass: UnitClass | null, t: Target, buildingMult: number): number {
    if (t.isBuilding) return buildingMult;
    return attackerClass ? counterMultiplier(attackerClass, t.stats.unitClass) : 1;
  }

  /**
   * `pure`: daune fără armură și fără efectele de protecție (de exemplu Castle Wrath).
   * `source`: unitatea care lovește direct (atac de aproape sau abilitate). Dacă e un erou și dă lovitura de grație,
   * primește experiență cât aurul pe care îl aduce victima. Dacă ucide altcineva din armata lui (soldat, turn, castel,
   * Castle Wrath), eroul primește doar o parte (HERO_LEVELS.allyXpShare), și doar dacă e în viață și victima moare
   * aproape de el (HERO_LEVELS.allyXpRange).
   */
  private dealDamage(
    t: Target,
    amount: number,
    by: number,
    buildingMult: number,
    attackerClass: UnitClass | null,
    pure = false,
    source?: Unit,
  ): void {
    if (!t.alive) return;
    const dealt = pure
      ? amount
      : amount *
        Simulation.armorMultiplier(this.armorOf(t)) *
        Simulation.damageMultiplier(attackerClass, t, buildingMult) *
        (t.isBuilding ? 1 : this.mods(t).damageTaken * this.homeGuard(t));
    const attacker = this.players[by];
    // La statistici numărăm doar viața luată efectiv (nu și ce trece de zero).
    const taken = Math.min(dealt, t.hp);
    if (t.isBuilding) attacker.stats.damageToBuildings += taken;
    else attacker.stats.damageToUnits += taken;
    // Prada vikingilor: fiecare lovitură într-o clădire aduce aur, nu doar cea care o dărâmă.
    if (t.isBuilding) this.earnBySpecialty(attacker, taken * plunderRate(attacker.civ, attacker.levels));
    t.hp -= dealt;
    if (t.hp > 0) return;
    t.hp = 0;
    t.alive = false;
    const bounty = t.isBuilding ? BUILDING_BOUNTY[t.type] : this.unitBounty(t);
    if (source?.kind === 'hero') {
      if (source.alive) this.giveHeroXp(source, bounty);
    } else {
      const hero = this.heroOf(by);
      if (hero && dist(hero, t) - t.radius <= HERO_LEVELS.allyXpRange) this.giveHeroXp(hero, bounty * HERO_LEVELS.allyXpShare);
    }
    // Un jucător eliminat nu mai are ce face cu aurul (nu mai poate cumpăra nimic).
    if (attacker.castle.alive) this.earn(attacker, bounty);
    if (!t.isBuilding) this.earnBySpecialty(attacker, bounty * killGoldBonus(attacker.civ, attacker.levels));
    if (t.isBuilding && t.type === 'tower') {
      attacker.stats.towersDestroyed++;
      this.events.push({ type: 'towerDestroyed', slot: t.owner, lane: this.players[t.owner].gates[(t as Tower).gate].lane, by });
    } else if (t.isBuilding && t.type === 'barracks') {
      attacker.stats.barracksDestroyed++;
      this.events.push({ type: 'barracksDestroyed', slot: t.owner, lane: (t as Barracks).lane, by });
    } else if (t.isBuilding) {
      attacker.stats.castlesDestroyed++;
      this.destroyCastle(t.owner, by);
    } else {
      attacker.kills++;
      this.players[t.owner].unitsLost++;
      if (t.kind === 'hero') {
        this.heroDown(t);
        this.events.push({ type: 'heroDied', slot: t.owner, by });
      }
    }
  }

  // ---------------------------------------------------------------- panoul de debug (doar singleplayer)

  /** Debug: dărâmă pe loc o clădire, ca și cum ar fi distrus-o jucătorul `by` (cu aur, XP și evenimente). */
  debugDestroy(b: Building, by: number): void {
    this.dealDamage(b, b.hp, by, 1, null, true);
  }

  /** Debug: pornește acum evenimentul formațiilor (dacă nu e deja deschis). */
  debugFormations(): void {
    if (!this.isOver && !this.formationChoice) this.openFormationChoice();
  }

  /** Debug: eroul jucătorului trece la nivelul următor (dacă e pe hartă; altfel crește doar nivelul păstrat). */
  debugHeroLevel(slot: number): void {
    const p = this.players[slot];
    const h = this.heroOf(slot);
    if (h?.alive) this.giveHeroXp(h, heroXpToNext(p.heroLevel) - p.heroXp);
    else {
      p.heroLevel++;
      p.heroXp = 0;
      this.events.push({ type: 'heroLevel', slot, level: p.heroLevel });
    }
  }

  private destroyCastle(slot: number, by: number): void {
    const player = this.players[slot];
    const remaining = this.aliveSlots().length;
    player.eliminatedAt = this.time;
    player.place = remaining + 1;
    // Barăcile cad odată cu castelul (nu mai are cine trimite valuri), fără aur pentru nimeni.
    for (const b of player.barracks) Object.assign(b, { alive: false, hp: 0, rebuiltAt: null });
    // Unitățile jucătorului eliminat (și eroul lui) rămân pe hartă și luptă mai departe până mor; la fel turnurile
    // cetății care mai stau în picioare: trag în continuare, iar ceilalți le pot dărâma pentru aur.
    // Doar că nu mai vin valuri noi și jucătorul eliminat nu mai primește aur.
    this.events.push({ type: 'castleDestroyed', slot, by });
    this.recordSample();

    if (remaining <= 1) {
      const winner = this.aliveSlots()[0] ?? by;
      this.winner = winner;
      this.players[winner].place = 1;
      this.events.push({ type: 'gameOver', winner });
    }
  }

  // ---------------------------------------------------------------- coliziuni

  /**
   * Împinge unitățile suprapuse una de alta și le ține în afara clădirilor și pe teren de mers
   * (culoare, piața din centru, terenul cetăților până la zidul din spate), nu pe iarbă.
   */
  private separate(): void {
    this.grid.clear();
    for (const u of this.units) if (u.alive) this.grid.insert(u);
    for (const u of this.units) {
      if (!u.alive) continue;
      this.grid.query(u.x, u.y, 22, (o) => {
        if (o === u || !o.alive || o.id < u.id) return;
        // Unitățile aliate din grupuri diferite trec una pe lângă alta (o formație nu blochează alta pe culoar).
        if (o.owner === u.owner && o.formation !== u.formation && (o.formation || u.formation)) return;
        let dx = o.x - u.x;
        let dy = o.y - u.y;
        let d = Math.hypot(dx, dy);
        const min = u.radius + o.radius;
        if (d >= min) return;
        if (d < 0.01) {
          dx = Math.cos(u.id);
          dy = Math.sin(u.id);
          d = 1;
        }
        const push = (min - d) * 0.5;
        u.x -= (dx / d) * push;
        u.y -= (dy / d) * push;
        o.x += (dx / d) * push;
        o.y += (dy / d) * push;
      });
      for (const p of this.players) {
        // Toate clădirile unei cetăți stau pe terenul ei.
        if (dist(u, p.castle) > BASE.groundRadius + u.radius) continue;
        for (const c of [p.castle, ...p.towers, ...p.barracks]) {
          if (!c.alive) continue;
          const dx = u.x - c.x;
          const dy = u.y - c.y;
          const d = Math.hypot(dx, dy) || 1;
          const min = c.radius + u.radius;
          if (d < min) {
            u.x = c.x + (dx / d) * min;
            u.y = c.y + (dy / d) * min;
          }
        }
      }
      const ground = clampToWalkable(u, u.radius);
      u.x = Math.max(u.radius, Math.min(WORLD_SIZE - u.radius, ground.x));
      u.y = Math.max(u.radius, Math.min(WORLD_SIZE - u.radius, ground.y));
    }
  }

  /** Distanța dintre marginile a două entități. */
  private gap(a: { x: number; y: number; radius: number }, b: { x: number; y: number; radius: number }): number {
    return Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
  }
}

/** Aurul primit de cine distruge fiecare fel de clădire. */
const BUILDING_BOUNTY: Record<Building['type'], number> = {
  castle: ECONOMY.castleBounty,
  tower: ECONOMY.towerBounty,
  barracks: ECONOMY.barracksBounty,
};

/**
 * Dacă drumul drept de la `u` la (tx, ty) trece prin corpul clădirii `b` (cu `margin` în plus), întoarce un punct de pe
 * partea clădirii unde e deja unitatea; altfel null. Punctul e la `reach` × distanța minimă, iar pe măsură ce unitatea
 * înaintează se mută odată cu ea, deci unitatea ocolește clădirea pe margine.
 */
function sidestep(u: Vec & { radius: number }, b: Building, tx: number, ty: number, margin: number, reach: number): Vec | null {
  const dx = tx - u.x;
  const dy = ty - u.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const clear = b.radius + u.radius + margin;
  // Cât de departe, pe drum, e punctul cel mai apropiat de clădire, și cât de aproape trece drumul de centrul ei.
  const along = ((b.x - u.x) * dx + (b.y - u.y) * dy) / len;
  if (along <= 0 || along >= len) return null;
  const side = ((b.x - u.x) * dy - (b.y - u.y) * dx) / len;
  if (Math.abs(side) >= clear) return null;
  // Ocolește pe partea pe care e deja (la egalitate, pe o parte fixă).
  const sign = side > 0 ? 1 : -1;
  return { x: b.x - (dy / len) * clear * sign * reach, y: b.y + (dx / len) * clear * sign * reach };
}

/** Culori de rezervă pentru jucătorii care au aceeași civilizație cu altcineva. */
const EXTRA_COLORS = ['#e67e22', '#1abc9c', '#ecf0f1', '#e84393'];
const ROMAN = ['', 'II', 'III', 'IV'];

/**
 * Numele și culoarea fiecărui jucător. Mai mulți jucători pot avea aceeași civilizație (în multiplayer):
 * primul păstrează culoarea civilizației, ceilalți primesc o culoare nefolosită și un număr („Romans II”).
 */
export function playerLooks(civs: readonly CivId[]): { name: string; color: number; css: string }[] {
  const used = new Set(civs.map((c) => CIV_BY_ID[c].css));
  const spare = [...PLAYABLE_CIVS.map((c) => c.css), ...EXTRA_COLORS].filter((c) => !used.has(c));
  const seen = new Map<CivId, number>();
  return civs.map((id) => {
    const civ = CIV_BY_ID[id];
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    const dup = civs.filter((c) => c === id).length > 1;
    const css = n === 0 ? civ.css : spare.shift() ?? civ.css;
    return { name: dup && n > 0 ? `${civ.name} ${ROMAN[n] ?? n + 1}` : civ.name, color: parseInt(css.slice(1), 16), css };
  });
}

/** La ce val apare evenimentul formațiilor (null = deloc): în majoritatea meciurilor (FORMATION_EVENT.chance), devreme sau târziu. */
function pickFormationWave(mode: 'random' | 'off' | number, rng: Rng): number | null {
  if (mode === 'off') return null;
  if (typeof mode === 'number') return mode;
  if (rng.next() >= FORMATION_EVENT.chance) return null;
  const [lo, hi] = rng.next() < 0.5 ? FORMATION_EVENT.earlyWaves : FORMATION_EVENT.lateWaves;
  return lo + Math.floor(rng.next() * (hi - lo + 1));
}
