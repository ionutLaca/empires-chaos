import { AiPlayer, PERSONALITIES, type Personality } from './ai';
import { BARRACKS, BASE, BUILDING_DAMAGE_BY_CLASS, CASTLE, CASTLE_WRATH, FIRST_WAVE_DELAY, LANE_WIDTH, MONUMENT, PROJECTILE_SPEED, REINFORCEMENTS, TOWER, WAVE_INTERVAL, WORLD_SIZE, waveComposition, type WaveComposition } from './config';
import {
  CIVS,
  CIV_BY_ID,
  HERO_INDEXES,
  HERO_KINDS,
  MAX_UNIT_HP,
  PLAYABLE_CIVS,
  UNIT_KINDS,
  heroIndexOf,
  isHeroKind,
  isRangedUnit,
  type CivDef,
  type CivId,
  type HeroIndex,
  type HeroKind,
  type PriestSpell,
  type UnitClass,
  type UnitKind,
  type UnitStats,
} from './civs';
import { counterMultiplier } from './counters';
import {
  HERO,
  HERO_LEVELS,
  heroDamageFactor,
  heroHpFactor,
  heroPower,
  heroPrice,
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
  length,
  onWalkableGround,
  pathLength,
  ringRoute,
  shortestPath,
  type GateLayout,
  type Vec,
} from './map';
import { Rng } from './rng';
import { SpatialGrid } from './spatial';
import { LOOK_AHEAD, detour, isClear, type Obstacle } from './steering';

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
  /** Aurele eroilor aliați din apropiere (recalculate la fiecare pas), sau null dacă nu e niciunul. */
  aura: BuffEffect[] | null;
  /** Doar pentru eroi: momentul de la care poate fi folosită din nou fiecare abilitate. */
  abilityReadyAt: number[];
  /** Formația din care face parte (după evenimentul formațiilor); null = merge pe cont propriu. */
  formation: Formation | null;
  /** Locul unității în formație, față de punctul de conducere. */
  rank: Rank;
  /** Cât a mers singură la ultimul pas (0, 0 = stă pe loc). Cine merge peste altul se dă el la o parte (vezi separate). */
  stepX: number;
  stepY: number;
  /** La ultimul pas a vrut să meargă, dar a ținut-o pe loc altcineva, aflat în drumul ei. */
  held: boolean;
  /** Luptă de pe loc: nu o mută nimeni, cât timp are ținta în rază. */
  planted: boolean;
  /** Pe ce parte ocolește: 1, -1 sau 0 (încă n-a avut pe cine). */
  side: number;
  /** Doar la corp la corp: nu are loc lângă niciun inamic, deci așteaptă în spatele celor care luptă. */
  queued: boolean;
  /** Cât loc vrea între ea și cei care stau pe loc: ELBOW_ROOM, sau mai puțin după ce a așteptat la rând. */
  room: number;
  /** Câți luptători de corp la corp o au ca țintă. */
  attackers: number;
}

/** Cineva sau ceva care stă pe loc, văzut de o unitate care merge (`clear` = cât de departe trece ea pe lângă el). */
interface Standing extends Obstacle {
  /** De la ce distanță dintre centre se ating: mai aproape de atât, locul e al lui. */
  touch: number;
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
  /** De unde începe segmentul de drum de dinainte de cel curent: cine mai e pe el e doar în urmă, nu pe alt culoar. */
  cameFrom: Vec;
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
  /** Doar în multiplayer: câte secunde mai sunt până alege calculatorul pentru cine n-a ales (le numără serverul). */
  left?: number;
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
  /** Eroul care a tras, ca să primească experiența pentru ce ucide (doar în simulare; nu se trimite în multiplayer). */
  hero?: Unit;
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

/** Unul dintre cei doi eroi ai unui jucător: ce rămâne și cât timp eroul e mort sau încă necumpărat. */
export interface HeroState {
  /** Momentul de la care eroul poate fi cumpărat din nou cu prețul obișnuit (după moartea lui). */
  readyAt: number;
  /** De câte ori a fost cumpărat. */
  bought: number;
  /** Nivelul (de la 1, fără limită); rămâne și după ce eroul moare. */
  level: number;
  /** Experiența strânsă spre nivelul următor (heroXpToNext(level) ca să treacă de nivel). */
  xp: number;
}

const newHero = (): HeroState => ({ readyAt: 0, bought: 0, level: 1, xp: 0 });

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
  /** Cei doi eroi ai jucătorului (indicele e cel din civ.heroes): fiecare cu nivelul și așteptarea lui. */
  heroes: [HeroState, HeroState];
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
  unitsTrained: { melee: 0, ranged: 0, priest: 0, heavy: 0, siege: 0, hero: 0, hero2: 0 },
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
  /** `survivors`: eroii care au fost în zonă și au scăpat (au pierdut doar MAX_UNIT_HP): al cui și care dintre cei doi. */
  | { type: 'wrath'; slot: number; killed: number; survivors: { slot: number; hero: HeroIndex }[] }
  /** Eroul `hero` (0 sau 1, din civ.heroes) a pornit pe culoarul spre baza `lane`. */
  | { type: 'hero'; slot: number; hero: HeroIndex; lane: number }
  /** Eroul `hero` și-a folosit abilitatea `ability` (0 sau 1), cu efectul centrat în (x, y). */
  | { type: 'heroAbility'; slot: number; hero: HeroIndex; ability: number; x: number; y: number }
  | { type: 'heroDied'; slot: number; hero: HeroIndex; by: number }
  /** Eroul `hero` al jucătorului a ajuns la nivelul `level`. */
  | { type: 'heroLevel'; slot: number; hero: HeroIndex; level: number }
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

// Cum se așază în luptă: nimeni nu împinge pe nimeni (vezi closeIn, findDuel și separate)
/** Cât loc își lasă între ele unitățile care stau pe loc: pe ecran, oamenii sunt mai lați decât cercurile lor de aici. */
const ELBOW_ROOM = 2;
/** Cine are deja inamicul în rază, dar își mai caută un loc, se mulțumește cu tot mai puțin: cu atât mai puțin pe secundă... */
const SETTLES = 2;
/** ...până îi atinge pe ceilalți (cu totul în altul nu se oprește nimeni). */
const TOUCHES = -0.5;
/** Cine merge trece pe lângă ele cu atât mai departe, ca un loc la care a avut cum să ajungă să fie destul de larg. */
const PASSING = 0.2;
/** Printre arcașii, preoții și mașinile de asediu aliate care stau pe loc trece oricine, cât de lat ar fi: ocolește doar atât din raza lor. */
const LOOSE_RANKS = 0.6;
/** Doi dintre ei, opriți amândoi, nu rămân unul în altul: stau la cel puțin atât din distanța la care s-ar atinge. */
const CLOSE_RANKS = 0.6;
/** Un luptător de corp la corp merge și cu atât mai departe pentru un inamic cu care nu se bate deja altcineva... */
const CROWDED = 25;
/** ...și cu atât mai departe pentru cel care se bate cu el. */
const RIVAL = 15;
/** La câți inamici caută drum un luptător de corp la corp, la o alegere a țintei; dacă n-are loc la niciunul, așteaptă. */
const SCOUTED = 4;
/** Cât de departe caută drum pe lângă ceilalți: pașii din gând și lungimea lor. */
const SCOUT_STEPS = 18;
const SCOUT_STRIDE = 7;
/** Pe partea pe care o ocolește deja, drumul poate fi cu atâția pași mai lung. */
const SCOUT_KEEPS = 3;
/** Cât se poate abate de la drumul drept cine are loc să ajungă la inamic, respectiv cine așteaptă la rând (radiani). */
const AROUND = 2.4;
const IN_LINE = 0.7;
/** ...și cine e la câțiva pași de locul lui: orice pas îl aduce mai aproape de el. */
const NEARER = 1.2;
/** Ocolește mai departe pe partea aleasă, chiar dacă pe cealaltă ar fi mai scurt cu cel mult atât (radiani). */
const KEEP_SIDE = 1;
/** Un luptător de corp la corp se apropie până la atât din raza lui, apoi stă pe loc cât are ținta în rază. */
const STEP_IN = 0.75;
/** Un arcaș care nu are loc liber mai în spate se apropie de inamic până la atât, apoi își caută loc pe margini. */
const RANGED_CLOSEST = 40;
/** Cu cât se mută, cel mult, la un pas al simulării, cine a intrat în altul. */
const SEPARATE_STEP = 3;
/** Cu cât se apropie de ieșire, la un pas al simulării, cine e pe ruinele unei barăci când începe reclădirea: cât un mers grăbit. */
const LEAVE_STEP = 2;
/** Peste partea asta din pasul ei dată înapoi, o unitate nu mai înaintează (vezi `held`). */
const HELD = 0.6;
/** Raza celei mai late unități (eroul în carul de luptă), pentru căutarea vecinilor. */
const WIDEST = Math.max(...CIVS.flatMap((c) => UNIT_KINDS.map((k) => c.units[k].radius)));

// Formații de luptă
/** Dacă un soldat (nu mașinile de asediu) e mai departe de atât de locul lui, formația îl așteaptă... */
const REGROUP_LAG = 25;
/** ...până ajunge la mai puțin de atât... */
const REGROUP_DONE = 8;
/** ...dar nu la nesfârșit (de exemplu, un soldat blocat în îmbulzeala unei lupte): după atâtea secunde pleacă. */
const REGROUP_MAX_WAIT = 5;
/** Un soldat care e mai în față decât locul lui cu mai mult de atât nu se întoarce la el: stă și îi așteaptă pe ceilalți. */
const RANK_AHEAD = 2;
/** Cine e mai în urmă de atât nu mai ține formația pe loc: se luptă singur, ca unul de pe alt culoar, apoi vine după ea. */
const RANK_LEFT_BEHIND = 250;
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
  /** Eroii a căror moarte a pornit deja așteptarea (heroDown se cheamă și din kill, și din curățenia de la final de pas). */
  private readonly fallenHeroes = new WeakSet<Unit>();
  /** Evenimente noi de la ultima citire; interfața le golește cu takeEvents(). */
  private events: SimEvent[] = [];
  private nextUnitId = 1;
  private readonly rng: Rng;
  private readonly grid = new SpatialGrid<Unit>(WORLD_SIZE, 80);
  /** Doar cele care stăteau pe loc la începutul pasului: pe ele le ocolesc cei care merg. */
  private readonly standing = new SpatialGrid<Unit>(WORLD_SIZE, 40);
  /** Toate, cu celule mici, ca să vedem cine a intrat în cine (de la finalul pasului trecut). */
  private readonly near = new SpatialGrid<Unit>(WORLD_SIZE, 24);
  /** Unde erau unitățile înainte să se dea la o parte unele din calea altora (x, y, x, y...). */
  private readonly before: number[] = [];
  /** Toate clădirile fiecărui jucător, la un loc. */
  private readonly buildings: Building[][];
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
      heroes: [newHero(), newHero()],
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
    this.buildings = this.players.map((p) => [...p.towers, ...p.barracks, p.castle]);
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

  /** A trecut timpul de ales (în multiplayer): pentru cine n-a ales, alege calculatorul, după personalitatea poziției. */
  finishFormationChoice(): void {
    this.formationChoice?.picks.forEach((pick, slot) => {
      if (pick === null) this.chooseFormation(slot, this.makeAi(slot, this.personalityBySlot[slot]).chooseFormation(this.wave));
    });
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

  /** Eroul `hero` (0 sau 1) al unui jucător, dacă e viu pe hartă. */
  heroOf(slot: number, hero: HeroIndex): Unit | undefined {
    const kind = HERO_KINDS[hero];
    return this.units.find((u) => u.alive && u.owner === slot && u.kind === kind);
  }

  /**
   * Secundele rămase până când eroul `hero` poate fi cumpărat din nou cu prețul obișnuit (0 = acum), sau null dacă nu
   * se mai poate. Așteptarea pornește când moare; cât e în viață, nu se poate cumpăra încă o dată (vezi heroCost).
   */
  heroCooldown(slot: number, hero: HeroIndex): number | null {
    const p = this.players[slot];
    if (!p.castle.alive || this.isOver) return null;
    return Math.max(0, p.heroes[hero].readyAt - this.time);
  }

  /**
   * Costul eroului, sau null dacă acum nu poate fi cumpărat (e deja pe hartă sau castelul a căzut). Cât se așteaptă după
   * moartea lui, costă mai mult, cu atât mai mult cu cât mai e de așteptat (heroPrice).
   */
  heroCost(slot: number, hero: HeroIndex): number | null {
    const wait = this.heroCooldown(slot, hero);
    if (wait === null || this.heroOf(slot, hero)) return null;
    return heroPrice(wait);
  }

  /**
   * Cumpără eroul `hero` (0 sau 1) și îl trimite pe culoarul spre baza `lane` (una din laneTargets), dacă baraca de pe el e
   * în picioare. Celălalt erou nu contează: pot fi amândoi pe hartă, chiar pe același culoar.
   */
  buyHero(slot: number, lane: number, hero: HeroIndex): boolean {
    if (hero !== 0 && hero !== 1) return false;
    const kind = HERO_KINDS[hero];
    // Un erou mort chiar în pasul ăsta e încă în listă: moartea lui pornește întâi așteptarea (se plătește și ea).
    for (const u of this.units) if (!u.alive && u.owner === slot && u.kind === kind) this.heroDown(u);
    const cost = this.heroCost(slot, hero);
    const p = this.players[slot];
    if (cost === null || p.gold < cost || !this.barracksOf(slot, lane)?.alive) return false;
    const route = this.laneFor(slot, lane);
    if (!route) return false;
    const state = p.heroes[hero];
    p.gold -= cost;
    p.stats.goldOnHeroes += cost;
    state.bought++;
    // Plătit mai devreme: așteptarea s-a încheiat (următoarea moarte pornește una nouă, în heroDown).
    state.readyAt = Math.min(state.readyAt, this.time);
    this.spawnGroup(p, route.route, route.targetBase, [kind], lane);
    this.events.push({ type: 'hero', slot, hero, lane });
    return true;
  }

  /**
   * Moartea eroului: de acum pornește așteptarea până poate fi cumpărat din nou, o singură dată pentru fiecare erou.
   * Ținem minte eroul, nu ne uităm la `readyAt`: mort de Castle Wrath și adus înapoi pe aur în același pas, până
   * la curățenia de la final, ar fi pornit o a doua așteptare, cu eroul nou în viață.
   */
  private heroDown(h: Unit): void {
    if (this.fallenHeroes.has(h)) return;
    this.fallenHeroes.add(h);
    const state = this.heroState(h);
    state.readyAt = this.time + heroRespawnTime(state.level);
  }

  /** Starea (nivelul, experiența, așteptarea) eroului de pe hartă. */
  private heroState(h: Unit): HeroState {
    return this.players[h.owner].heroes[heroIndexOf(h.kind as HeroKind)];
  }

  /** Nivelul unui erou de pe hartă (1 pentru celelalte unități). */
  private levelOf(u: Unit): number {
    return isHeroKind(u.kind) ? this.heroState(u).level : 1;
  }

  /** Eroul primește experiență; poate trece peste mai multe nivele deodată. */
  private giveHeroXp(h: Unit, xp: number): void {
    const state = this.heroState(h);
    state.xp += xp;
    while (state.xp >= heroXpToNext(state.level)) {
      state.xp -= heroXpToNext(state.level);
      state.level++;
      // Viața maximă crește, iar eroul primește și viața câștigată.
      const maxHp = h.stats.hp * heroHpFactor(state.level);
      if (h.alive) h.hp += maxHp - h.maxHp;
      h.maxHp = maxHp;
      this.events.push({ type: 'heroLevel', slot: h.owner, hero: heroIndexOf(h.kind as HeroKind), level: state.level });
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

  /** Aura eroului `hero` al unui jucător, întărită după nivelul lui. */
  heroAura(slot: number, hero: HeroIndex): HeroAura {
    const p = this.players[slot];
    return scaleEffect(p.civ.heroes[hero].aura, heroPower(p.heroes[hero].level));
  }

  /**
   * Aurele eroilor: fiecare unitate din raza aurei unui erou aliat primește efectul, cât timp e acolo. Cu amândoi eroii
   * aproape, se adună ambele aure (chiar și un erou o primește pe a celuilalt).
   */
  private applyAuras(): void {
    for (const u of this.units) u.aura = null;
    for (const h of this.units) {
      if (!h.alive || !isHeroKind(h.kind)) continue;
      const aura = this.heroAura(h.owner, heroIndexOf(h.kind));
      this.grid.query(h.x, h.y, aura.radius, (o) => {
        if (o.owner === h.owner && o.alive && dist(o, h) <= aura.radius) o.aura = o.aura ? [...o.aura, aura] : [aura];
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
    if (u.aura) for (const a of u.aura) add(a);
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
      if (o.alive && pick(o) && length(o.x - x, o.y - y) - o.radius <= radius) out.push(o);
    });
    return out;
  }

  /** Eroul își folosește singur abilitățile, când are sens (destui inamici în jur, aliați răniți etc.). */
  private updateHeroAbilities(h: Unit): void {
    const hero = heroIndexOf(h.kind as HeroKind);
    const def = this.players[h.owner].civ.heroes[hero];
    def.abilities.forEach((a, i) => {
      if (this.time < h.abilityReadyAt[i] || !h.alive) return;
      const at = this.castHeroAbility(h, a);
      if (!at) return;
      h.abilityReadyAt[i] = this.time + a.cooldown;
      this.events.push({ type: 'heroAbility', slot: h.owner, hero, ability: i, x: at.x, y: at.y });
    });
  }

  /** Folosește abilitatea, dacă situația o cere; întoarce centrul efectului sau null dacă n-a folosit-o. */
  private castHeroAbility(h: Unit, a: HeroAbility): Vec | null {
    const enemy = (o: Unit) => o.owner !== h.owner;
    const ally = (o: Unit) => o.owner === h.owner;
    // Abilitățile cresc cu nivelul eroului.
    const power = heroPower(this.levelOf(h));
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
      case 'repair': {
        // Doar clădirile în picioare: o baracă dărâmată se reclădește, nu se repară.
        const p = this.players[h.owner];
        const near = [p.castle, ...p.towers, ...p.barracks].filter((b) => b.alive && dist(b, h) - b.radius <= a.radius);
        const missing = near.reduce((s, b) => s + b.maxHp - b.hp, 0);
        if (missing < a.minMissing) return null;
        const fraction = Math.min(1, a.fraction * power);
        for (const b of near) {
          const before = b.hp;
          b.hp = Math.min(b.maxHp, b.hp + b.maxHp * fraction);
          p.stats.healing += b.hp - before;
        }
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
      (o) => o.owner === u.owner && o !== u && o.stats.unitClass !== 'siege' && o.maxHp - o.hp >= spell.amount,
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
    const survivors: { slot: number; hero: HeroIndex }[] = [];
    for (const u of this.units) {
      if (!u.alive || u.owner === slot || !this.inWrathZone(slot, u)) continue;
      // Eroii nu mor pe loc: pierd cât are cea mai rezistentă unitate obișnuită. Unul cu mai multă viață scapă,
      // deci un erou cu nivel mare rezistă, iar unul slăbit în luptă moare.
      const hero = isHeroKind(u.kind);
      this.dealDamage(u, hero ? MAX_UNIT_HP : u.hp, slot, 1, null, true);
      if (!u.alive) killed++;
      else if (hero) survivors.push({ slot: u.owner, hero: heroIndexOf(u.kind as HeroKind) });
    }
    for (const pr of this.projectiles) if (!pr.target.alive) pr.alive = false;
    // Jurnalul spune și cine a scăpat: altfel jucătorul vede doar „N enemies destroyed” și eroul încă în picioare.
    this.events.push({ type: 'wrath', slot, killed, survivors });
    return true;
  }

  /** Daunele unei unități, cu upgrade-ul „Forged Weapons” (se aplică și unităților deja pe hartă), unirea dacilor și nivelul eroului. */
  unitDamage(u: Unit): number {
    const p = this.players[u.owner];
    const level = isHeroKind(u.kind) ? heroDamageFactor(this.levelOf(u)) : 1;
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
    this.standing.clear();
    for (const u of this.units) {
      u.attackers = 0;
      if (!u.alive) continue;
      this.grid.insert(u);
      if (u.stepX === 0 && u.stepY === 0) this.standing.insert(u);
    }
    for (const u of this.units) if (u.alive && u.target && !u.target.isBuilding && !isRangedUnit(u)) u.target.attackers++;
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
    for (const u of this.units) if (!u.alive && isHeroKind(u.kind)) this.heroDown(u);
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
    const len = length(first.x - origin.x, first.y - origin.y);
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
      cameFrom: origin,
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
    // Eroul vine cu viața nivelului la care a ajuns.
    const maxHp = isHeroKind(kind) ? stats.hp * heroHpFactor(this.players[slot].heroes[heroIndexOf(kind)].level) : stats.hp;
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
      abilityReadyAt: isHeroKind(kind) ? [this.time + HERO.firstCast, this.time + HERO.firstCast] : [],
      formation: null,
      rank: { back: 0, side: 0 },
      stepX: 0,
      stepY: 0,
      held: false,
      planted: false,
      side: 0,
      queued: false,
      room: ELBOW_ROOM,
      attackers: 0,
    };
    this.players[slot].stats.unitsTrained[kind]++;
    this.units.push(u);
    return u;
  }

  // ---------------------------------------------------------------- unități

  private updateUnit(u: Unit, dt: number): void {
    u.stepX = 0;
    u.stepY = 0;
    u.cooldown -= dt;
    u.attackFlash = Math.max(0, u.attackFlash - dt);
    u.retargetIn -= dt;
    if (u.buffs.length > 0) u.buffs = u.buffs.filter((b) => b.until > this.time);
    if (isHeroKind(u.kind)) {
      u.hp = Math.min(u.maxHp, u.hp + HERO.regen * (u.maxHp / u.stats.hp) * dt);
      if (u.retargetIn <= 0) this.updateHeroAbilities(u);
      if (!u.alive) return;
    }
    const spell = u.stats.spell;
    if (spell?.type === 'heal' && u.cooldown <= 0) this.castHeal(u, spell);
    this.stayOnRuinedLane(u);

    const aggro = isRangedUnit(u) ? u.stats.range + RANGED_AGGRO_EXTRA : MELEE_AGGRO;

    // Cum gândește o unitate, în ordinea priorităților:
    // 1. cel mai apropiat inamic (unitate sau castel) pe care îl vede: merge la el și îl atacă;
    // 2. dacă nu vede pe nimeni, dar urmărea deja pe cineva care n-a fugit prea departe, continuă urmărirea;
    // 3. altfel merge pe culoarul ei și atacă primul inamic care îi iese în cale.
    //    Dacă urmărirea a dus-o pe alt culoar, continuă pe culoarul unde a ajuns (vezi followPath).
    const leash = LEASH_FACTOR * (u.formation ? FORMATIONS[u.formation.type].leash : 1);
    // Ținta e păstrată și dacă e mai departe, cât timp formația lui luptă (se ajută între ei).
    const helping = u.formation?.fighting && u.formation.members.some((m) => m !== u && m.target === u.target);
    if (u.target && (!u.target.alive || (!helping && this.gap(u, u.target) > aggro * leash))) u.target = null;
    if (!u.target) u.planted = false;
    // Cine se bate corp la corp cu o unitate nu se uită după alta până nu termină cu ea.
    const dueling = u.planted && !isRangedUnit(u) && !u.target!.isBuilding && this.gap(u, u.target!) <= u.stats.range;
    if (u.retargetIn <= 0 && !dueling) {
      u.retargetIn = RETARGET_INTERVAL;
      const old = u.target;
      u.target = this.findTarget(u, aggro) ?? (old?.alive && this.canEngage(u, old, this.gap(u, old)) ? old : null);
      // Rămas fără țintă, pornește chiar din pasul ăsta.
      if (!u.target) u.planted = false;
    }

    // În formație: când formația dă de inamici, toți soldații ei intră în luptă (formația se sparge),
    // atacând cel mai apropiat inamic cu care se luptă deja tovarășii lor. Se reface după luptă (updateFormation).
    if (!u.target && u.formation?.fighting) u.target = this.formationTarget(u, u.formation);

    const t = u.target;
    if (t && u.formation && !u.formation.fighting && !this.offFormationRoute(u, u.formation)) {
      // Formația merge mai departe (inamicul nu e la îndemână, de exemplu peste câmp, pe alt culoar):
      // arcașii trag din mers dacă au ținta în rază, dar nimeni nu se oprește și nu iese din rânduri după ea. Cine a ajuns
      // deja pe alt culoar se luptă întâi cu inamicii de acolo, nu le întoarce spatele ca să se întoarcă la formație.
      if (this.gap(u, t) <= u.stats.range && u.cooldown <= 0) this.attack(u, t);
      u.planted = false;
      this.keepRank(u, u.formation, dt);
      return;
    }
    if (t) {
      if (this.gap(u, t) <= u.stats.range && u.cooldown <= 0) this.attack(u, t);
      this.closeIn(u, t, dt);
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
    // (sau oricât de aproape ar trece de alte formații), își ia iar locul din ea (vezi keepRank).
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
    // Inamicul trebuie să poată fi lovit de pe drumul ei: altfel, soldatul ar pleca după el, s-ar îndepărta de drum, formația
    // ar înceta lupta, el s-ar întoarce și tot așa.
    const fighting = soldiers.some(
      ({ x, y, target: t, stats }) =>
        t?.alive && !this.offFormationRoute({ x, y }, f) && !this.offFormationRoute(t, f, stats.range) && this.walkLineClear({ x, y }, t),
    );
    if (fighting && !f.fighting && def.chargeSeconds) f.chargeUntil = this.time + def.chargeSeconds;
    if (!fighting && f.fighting) {
      // Formația se reface după luptă fără mașinile de asediu: ele merg de acum pe cont propriu.
      for (const m of siege) this.leaveFormation(m);
      f.members = f.members.filter((m) => m.formation === f);
      // Se reface acolo unde au ajuns primii soldați (dacă lupta a dus-o înainte pe culoar), ca nimeni să nu se întoarcă din drum.
      this.advanceToFront(f, soldiers);
    }
    f.fighting = fighting;
    let lag = 0;
    // Pe cine se luptă pe alt culoar sau mult în urmă nu îl așteaptă: vine el după ce termină. Doar fără niciun soldat nu pleacă.
    const present = marchers.filter((m) => !m.target || !this.offFormationRoute(m, f));
    for (const m of present) {
      const pos = this.rankPosition(f, m.rank);
      const gap = dist(pos, m);
      // Cine s-a oprit la câțiva pași de locul lui are pe altcineva acolo: nu mai ajunge mai aproape până nu pleacă formația.
      if (gap < REGROUP_LAG && m.stepX === 0 && m.stepY === 0) continue;
      // Pe cine a luat-o înainte nu îl așteaptă: el stă pe loc, iar formația îl ajunge din urmă (vezi keepRank).
      // Cine are de ocolit o clădire a cetății lui (baraca, la ieșirea din curte) îi ajunge din urmă pe ceilalți, afară.
      if (gap > lag && !this.isAhead(f, m, pos) && !this.wallAt(m, pos) && !this.wallBefore(m, pos)) lag = gap;
    }
    // Așteaptă soldații rămași în urmă (cu histerezis), dar nu la nesfârșit și nu în curte: rândurile se refac după ce a
    // trecut toată de baracă, că lângă ea s-ar înghesui.
    const leaving = dist(f, CASTLE_POS[f.owner]) < BARRACKS_DOOR + Math.max(...marchers.map((m) => m.rank.back));
    if (fighting || leaving || lag < REGROUP_DONE) f.regroupTime = 0;
    else if (lag > REGROUP_LAG || f.regroupTime > 0) f.regroupTime += dt;
    const regrouping = f.regroupTime > 0 && f.regroupTime < REGROUP_MAX_WAIT;

    if (!fighting && !regrouping && present.length > 0) {
      const before = { x: f.x, y: f.y, start: f.segmentStart };
      const stillSiege = f.members.filter((m) => m.kind === 'siege');
      const pace =
        def.waitsForSiege && stillSiege.length > 0 && soldiers.length > 0
          ? Math.min(...stillSiege.map((m) => m.stats.speed))
          : def.pace(marchers.map((m) => m.stats.speed));
      this.followPath(f, pace, dt);
      if (f.segmentStart !== before.start) f.cameFrom = before.start;
      // Formația se întoarce lin spre direcția în care merge.
      const wp = f.path[f.waypoint];
      if (wp && length(wp.x - f.x, wp.y - f.y) > 1 && (f.x !== before.x || f.y !== before.y)) {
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
   * Mută punctul de conducere înainte pe drum, până în dreptul primului soldat (niciodată înapoi), și după cotitură, dacă
   * până acolo a ajuns lupta: primii stau pe loc și îi așteaptă pe ceilalți, nimeni nu se întoarce. În cetatea inamică
   * nu intră așa: acolo formația se desface abia când ajunge mergând (vezi updateFormation).
   */
  private advanceToFront(f: Formation, soldiers: Unit[]): void {
    const route = [f.segmentStart, ...f.path.slice(f.waypoint)];
    const fortress = route.reduce((sum, p, i) => (i > 0 ? sum + dist(route[i - 1], p) : 0), 0) - ASSAULT_DISTANCE;
    const front = Math.max(...soldiers.map((m) => (this.offFormationRoute(m, f) ? -Infinity : this.alongRoute(f, m))));
    const to = Math.min(front, fortress);
    if (to <= this.alongRoute(f, f)) return;
    let left = Math.max(0, to);
    for (let i = 1; i < route.length; i++) {
      const [a, b] = [route[i - 1], route[i]];
      const len = dist(a, b);
      if (left > len) {
        left -= len;
        continue;
      }
      if (i > 1) {
        f.waypoint += i - 1;
        f.cameFrom = route[i - 2];
        f.segmentStart = a;
        f.heading = Math.atan2(b.y - a.y, b.x - a.x);
      }
      f.x = a.x + ((b.x - a.x) * left) / len;
      f.y = a.y + ((b.y - a.y) * left) / len;
      return;
    }
  }

  /**
   * Cât de departe pe drumul formației e un loc: distanța, măsurată pe drum (și prin cotituri), de la începutul
   * segmentului pe care merge ea acum. Negativă pentru cine n-a ajuns încă la el.
   */
  private alongRoute(f: Formation, at: Vec): number {
    let best = Infinity;
    let along = 0;
    let passed = 0;
    let a = f.segmentStart;
    for (let i = f.waypoint; i < f.path.length; i++) {
      const b = f.path[i];
      const len = dist(a, b) || 1;
      const k = Math.max(0, Math.min(1, ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / (len * len)));
      const d = length(a.x + (b.x - a.x) * k - at.x, a.y + (b.y - a.y) * k - at.y);
      if (d < best) {
        best = d;
        along = passed + k * len;
      }
      passed += len;
      a = b;
    }
    return along > 0 ? along : -dist(at, f.segmentStart);
  }

  /** True dacă soldatul a luat-o înaintea locului lui din formație (`pos`), pe drumul ei. */
  private isAhead(f: Formation, u: Unit, pos: Vec): boolean {
    return !this.offFormationRoute(u, f) && this.alongRoute(f, u) > this.alongRoute(f, pos) + RANK_AHEAD;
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

  /**
   * True dacă locul e departe de drumul formației (de la segmentul de dinainte până la ținta ei), adică pe alt culoar,
   * sau mult în urma ei; `reach` = de la ce distanță în plus se ajunge la el.
   */
  private offFormationRoute(at: Vec, f: Formation, reach = 0): boolean {
    if (dist(at, f) > RANK_LEFT_BEHIND + reach && this.alongRoute(f, at) < this.alongRoute(f, f)) return true;
    const route = [f.cameFrom, f.segmentStart, ...f.path.slice(f.waypoint)];
    for (let i = 1; i < route.length; i++) if (distToSegment(at, route[i - 1], route[i]) <= OFF_ROUTE + reach) return false;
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

  /** Clădirea cetății lui în care ar intra soldatul la locul `at` (cât iese formația din curte, de exemplu, baraca). */
  private wallAt(u: Unit, at: Vec): Building | undefined {
    return this.buildings[u.owner].find((b) => blocksWay(b) && dist(b, at) < b.radius + u.radius);
  }

  /** True dacă soldatul are de ocolit o clădire a cetății lui până la locul `at`. */
  private wallBefore(u: Unit, at: Vec): boolean {
    return this.buildings[u.owner].some((b) => blocksWay(b) && sidestep(u, b, at.x, at.y, 2, 1));
  }

  /**
   * Locul unui soldat în formație. Dacă acum cade într-o clădire a cetății lui, merge dincolo de ea, unde ajunge și
   * formația: oprit lângă ea, le-ar sta în cale celor care o ocolesc.
   */
  private placeInRanks(f: Formation, u: Unit): Vec {
    const pos = this.rankPosition(f, u.rank);
    const wall = this.wallAt(u, pos);
    if (!wall) return pos;
    const fx = Math.cos(f.heading);
    const fy = Math.sin(f.heading);
    const side = (pos.y - wall.y) * fx - (pos.x - wall.x) * fy;
    const past = wall.radius + u.radius + 2;
    return { x: wall.x + fx * past - fy * side, y: wall.y + fy * past + fx * side };
  }

  /**
   * Merge spre locul lui din formație, dar nu dă înapoi pe drum: dacă a luat-o înainte (după o luptă, de exemplu), stă pe
   * loc până îl ajung ceilalți, și așa are inamicii din față tot la îndemână. Dacă drumul drept până la locul lui trece
   * peste iarbă (după o cotitură), trece întâi prin cotitura prin care a trecut formația. Dacă nici până la cotitură nu are
   * drum drept (de exemplu, a urmărit inamici pe alt culoar), sau stă de câteva secunde pe loc departe de locul lui, iese
   * din formație și merge mai departe singur, pe culoare, pe drumul ei.
   */
  private keepRank(u: Unit, f: Formation, dt: number): void {
    // Lângă o cotitură, locul poate cădea pe iarbă: atunci așteaptă pe drum, cât mai aproape de el.
    const pos = clampToWalkable(this.placeInRanks(f, u), u.radius);
    if (this.isAhead(f, u, pos)) {
      this.rankStuck.delete(u);
      // Cât așteaptă, se mută doar în lateral, în dreptul locului lui, ca să nu stea în locul altcuiva. Dincoace sau dincolo
      // de o cotitură, „în lateral” ar fi de-a lungul celuilalt culoar: acolo stă pe loc.
      const a = f.segmentStart;
      const b = f.path[f.waypoint] ?? a;
      const len = dist(a, b) || 1;
      const [dx, dy] = [(b.x - a.x) / len, (b.y - a.y) / len];
      const side = (pos.y - u.y) * dx - (pos.x - u.x) * dy;
      const along = this.alongRoute(f, u);
      if (along > 0 && along < len) this.walkTo(u, u.x - dy * side, u.y + dx * side, u.stats.speed, dt);
      return;
    }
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
    const sl = length(sx, sy) || 1;
    // Ținta e punctul de trecere, deplasat lateral cu laneOffset (perpendicular pe direcția culoarului).
    const isLast = u.waypoint === u.path.length - 1;
    const tx = wp.x + (isLast ? 0 : (-sy / sl) * u.laneOffset);
    const ty = wp.y + (isLast ? 0 : (sx / sl) * u.laneOffset);
    // Prin dreptul unui castel în picioare nu se poate trece prin mijloc: ajunge să-l ocolească pe la margine.
    const castle = CASTLE_POS.indexOf(wp);
    const reach = WAYPOINT_REACHED + (castle >= 0 && this.players[castle].castle.alive ? CASTLE.radius + u.radius : 0);
    if (!isLast && length(tx - u.x, ty - u.y) < reach) {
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
   * La fel pentru turnuri și barăci, și cât se reclădesc. Dacă pe partea pe care e deja unitatea vine zidul (la turnurile
   * din spate, unde se termină el), le ocolește pe cealaltă. Clădirea atacată, aflată chiar la (tx, ty), nu se ocolește.
   */
  private aroundGates(u: Vec & { radius: number }, tx: number, ty: number): Vec | null {
    for (const p of this.players) {
      if (dist(u, p.castle) > BASE.groundRadius + BARRACKS.radius) continue;
      for (const b of [...p.barracks, ...p.towers]) {
        if (!blocksWay(b) || (b.x === tx && b.y === ty)) continue;
        const via = sidestep(u, b, tx, ty, 2, 1.05);
        if (via) return onWalkableGround(via) ? via : { x: 2 * b.x - via.x, y: 2 * b.y - via.y };
      }
    }
    return null;
  }

  /**
   * Merge spre un punct, ocolind barăcile, turnurile și unitățile care stau pe loc (punctul de conducere al unei formații
   * nu are corp, trece drept). Cine nu are loc pe lângă ceilalți merge drept: până la urmă se strecoară. La câțiva pași de
   * punct nu se mai plimbă pe lângă cei din jurul lui: merge doar cât se tot apropie, iar dacă punctul e ocupat (de un
   * soldat oprit acolo, de o baracă), rămâne lângă el.
   */
  private walkTo(u: Walker | Unit, tx: number, ty: number, speed: number, dt: number): void {
    if (!('stats' in u)) return this.moveToward(u, tx, ty, speed, dt);
    const via = this.aroundGates(u, tx, ty);
    const goal = via ?? { x: tx, y: ty };
    const far = dist(u, goal);
    const len = Math.min(far, speed * dt);
    if (len < 0.001) return;
    const obstacles = this.obstacles(u, null, 0, !via);
    // Dacă pe partea pe care ocolea l-a oprit ceva (zidul unui turn, marginea ierbii), o ia pe cealaltă.
    if (u.held) u.side = -u.side;
    const occupied = obstacles.some((o) => dist(o, goal) < o.touch && far < 2 * o.clear);
    const way = this.wayAround(u, goal, obstacles, Math.min(LOOK_AHEAD, far), occupied || far < LOOK_AHEAD ? NEARER : AROUND);
    if (way !== null || !occupied) this.stride(u, way ?? Math.atan2(goal.y - u.y, goal.x - u.x), len);
  }

  // ---------------------------------------------------------------- apropierea de inamic, fără împins

  /**
   * Se apropie de țintă până o are în rază, pe unde e loc, apoi stă pe loc și luptă (`planted`). Dacă pe locul acela stă
   * deja altcineva, un arcaș mai merge spre inamic, iar cine e aproape de el (și orice luptător de corp la corp) o ia în
   * jurul lui. Cine n-are pe unde trece se oprește lângă ceilalți și așteaptă: nu împinge pe nimeni.
   */
  private closeIn(u: Unit, t: Target, dt: number): void {
    const { range, speed } = u.stats;
    const gap = this.gap(u, t);
    const inRange = gap <= range;
    if (u.planted && inRange) {
      u.queued = false;
      return;
    }
    u.planted = false;
    const ranged = isRangedUnit(u);
    const via = this.aroundGates(u, t.x, t.y);
    const obstacles = this.obstacles(u, t, 0, !via);
    // Un luptător de corp la corp mai face un pas și după ce are inamicul în rază, dacă nu e nimeni în drum.
    const left = gap - (ranged ? range : range * STEP_IN);
    if (inRange) u.room = Math.max(TOUCHES, u.room - SETTLES * dt);
    else if (ranged) u.room = ELBOW_ROOM;
    const taken = inRange && this.crowded(u, u.room);
    if (inRange && !taken) u.planted = left <= 0 || !isClear(u, t, obstacles, left);
    // Doi care vor același loc se țin unul pe altul: rămâne primul care are inamicul în rază, iar celălalt își caută altul.
    else if (u.held && !ranged) {
      u.planted = inRange && !this.crowded(u, TOUCHES);
      if (!inRange) u.queued = true;
    }
    // Cine tot n-a găsit loc se oprește unde a ajuns, iar dacă e peste cineva, se dă la o parte (vezi separate).
    if (u.planted || (taken && u.room === TOUCHES)) return;
    if (taken && (!ranged || gap <= RANGED_CLOSEST)) obstacles.push({ x: t.x, y: t.y, touch: 0, clear: dist(u, t) });
    // Se uită doar până unde are inamicul în rază: cei de mai departe (din spatele inamicului, de exemplu) nu îl încurcă.
    const look = taken ? SCOUT_STRIDE : via ? LOOK_AHEAD : Math.min(LOOK_AHEAD, inRange ? left : gap - range);
    const way = this.wayAround(u, via ?? t, obstacles, look, u.queued ? IN_LINE : AROUND);
    if (way !== null) this.stride(u, way, Math.min(speed * dt, taken ? Infinity : left + 0.5));
    // Dacă a ajuns chiar peste cineva, nu se înfige acolo: iese dintre ei (vezi separate).
    else u.planted = inRange && !this.crowded(u, TOUCHES);
  }

  /**
   * True dacă pe locul unității stă deja altcineva, la mai puțin de `room` de marginea ei. Un luptător de corp la corp se
   * poate opri și printre arcașii lui, pe unde a și trecut (vezi obstacles).
   */
  private crowded(u: Unit, room: number): boolean {
    const melee = !isRangedUnit(u);
    let taken = false;
    this.near.query(u.x, u.y, u.radius + WIDEST + SEPARATE_STEP, (o) => {
      if (o === u || !o.alive || o.stepX !== 0 || o.stepY !== 0) return;
      const loose = melee && o.owner === u.owner && isRangedUnit(o);
      if (dist(u, o) < (loose ? o.radius * LOOSE_RANKS : u.radius + o.radius + room)) taken = true;
    });
    return taken;
  }

  /** Face un pas în direcția dată. Cine s-a oprit în marginea ierbii (o mașină lată, la colț) o ia spre unde încape. */
  private stride(u: Unit, way: number, len: number): void {
    if (u.held) {
      const ahead = { x: u.x + Math.cos(way) * LOOK_AHEAD, y: u.y + Math.sin(way) * LOOK_AHEAD };
      const fits = clampToWalkable(ahead, u.radius);
      if (fits !== ahead) way = Math.atan2(fits.y - u.y, fits.x - u.x);
    }
    u.stepX = Math.cos(way) * len;
    u.stepY = Math.sin(way) * len;
    u.x += u.stepX;
    u.y += u.stepY;
  }

  /** Direcția liberă (pe primele `look` unități) cea mai potrivită spre `goal`; null dacă ar trebui să se abată peste `most`. */
  private wayAround(u: Unit, goal: Vec, obstacles: Obstacle[], look: number, most: number): number | null {
    const straight = Math.atan2(goal.y - u.y, goal.x - u.x);
    if (obstacles.length === 0 || isClear(u, goal, obstacles, look)) return straight;
    // Un luptător care și-a căutat deja drumul (vezi scout) se ține de el: dacă a dat de un capăt, așteaptă până caută altul.
    const planned = u.side !== 0 && !u.queued && u.target && !isRangedUnit(u);
    const usual = u.side || 1;
    const len = Math.min(SCOUT_STRIDE, look + 0.5);
    const same = this.sideWay(u, straight, detour(u, goal, obstacles, look, most, usual), usual, len);
    const other = planned ? Infinity : this.sideWay(u, straight, detour(u, goal, obstacles, look, most, -usual), -usual, len);
    // Pe partea pe care a apucat-o merge mai departe, chiar dacă pe cealaltă ar fi puțin mai scurt.
    const side = same !== Infinity && same <= other + (u.side && KEEP_SIDE) ? usual : -usual;
    const turn = side === usual ? same : other;
    if (turn === Infinity) return null;
    u.side = side;
    return straight + side * turn;
  }

  /** Abaterea `turn` pe partea `side`, sau Infinity dacă pe acolo ar călca pe iarbă după `len` unități. */
  private sideWay(u: Unit, straight: number, turn: number, side: number, len: number): number {
    if (turn === Infinity) return turn;
    const way = straight + side * turn;
    const next = { x: u.x + Math.cos(way) * len, y: u.y + Math.sin(way) * len };
    return onWalkableGround(next, u.radius * 0.9) ? turn : Infinity;
  }

  /**
   * Cine și ce stă pe loc în jurul unității, la cel mult `reach` peste cât vede oricum în față; ținta ei nu se pune.
   * Clădirile (`walls`) nu se pun când merge deja pe lângă una (vezi aroundGates): altfel ar căuta două drumuri deodată.
   */
  private obstacles(u: Unit, t: Target | null, reach: number, walls = true): Standing[] {
    const list: Standing[] = [];
    this.standing.query(u.x, u.y, LOOK_AHEAD + WIDEST + u.radius + reach, (o) => {
      if (o === u || o === t || !o.alive || o.stepX !== 0 || o.stepY !== 0) return;
      const ally = o.owner === u.owner;
      // Soldații care așteaptă îi fac loc eroului lor; celălalt erou nu (doi eroi sunt egali în yields), deci e ocolit.
      if (ally && isHeroKind(u.kind) && !isHeroKind(o.kind) && !o.planted) return;
      const loose = ally && isRangedUnit(o);
      const touch = loose ? o.radius * LOOSE_RANKS : u.radius + o.radius;
      list.push({ x: o.x, y: o.y, touch, clear: loose ? touch : touch + u.room + PASSING });
    });
    if (!walls) return list;
    const far = BASE.groundRadius + 40 + reach;
    for (const p of this.players) {
      if (Math.abs(u.x - p.castle.x) > far || Math.abs(u.y - p.castle.y) > far) continue;
      for (const b of this.buildings[p.slot]) if (blocksWay(b) && b !== t) list.push({ x: b.x, y: b.y, touch: b.radius + u.radius, clear: b.radius + u.radius });
    }
    return list;
  }

  /**
   * Caută în gând un drum până lângă țintă, pe lângă cine stă pe loc. Întoarce pe ce parte ocolește (0 = e drum drept),
   * sau null dacă nu are loc: ținta e înconjurată, sau e în spatele unui rând de luptători.
   */
  private scout(u: Unit, t: Target): number | null {
    const obstacles = this.obstacles(u, t, SCOUT_STEPS * SCOUT_STRIDE * 0.75);
    if (isClear(u, t, obstacles, this.gap(u, t) - u.stats.range)) return 0;
    const left = this.scoutSide(u, t, obstacles, 1);
    const right = this.scoutSide(u, t, obstacles, -1);
    if (left === Infinity && right === Infinity) return null;
    // Nu se răzgândește pentru câțiva pași: altfel s-ar învârti pe loc între două drumuri la fel de lungi.
    return left <= right + u.side * SCOUT_KEEPS ? 1 : -1;
  }

  /**
   * Câți pași face până la țintă, ocolind numai pe partea `side`; Infinity dacă nu ajunge. Când ținta e departe, e destul
   * că se apropie bine de ea: restul drumului îl caută mai târziu.
   */
  private scoutSide(u: Unit, t: Target, obstacles: Obstacle[], side: number): number {
    const at = { x: u.x, y: u.y };
    const stop = t.radius + u.radius + u.stats.range;
    const far = dist(at, t) - stop;
    let left = far;
    for (let i = 0; i < SCOUT_STEPS; i++) {
      const look = Math.min(LOOK_AHEAD, left);
      const turn = isClear(at, t, obstacles, look) ? 0 : detour(at, t, obstacles, look, AROUND, side);
      if (turn === Infinity) return Infinity;
      const way = Math.atan2(t.y - at.y, t.x - at.x) + side * turn;
      const len = Math.min(SCOUT_STRIDE, left + 0.5);
      at.x += Math.cos(way) * len;
      at.y += Math.sin(way) * len;
      if (turn !== 0 && !onWalkableGround(at, u.radius * 0.9)) return Infinity;
      left = dist(at, t) - stop;
      if (left <= 0) return i + 1;
    }
    return far - left > (SCOUT_STEPS * SCOUT_STRIDE) / 2 ? SCOUT_STEPS + left / SCOUT_STRIDE : Infinity;
  }

  /**
   * Cu cine se bate un luptător de corp la corp, dintre inamicii pe care îi vede: cu cel mai apropiat la care are loc să
   * ajungă, de preferat unul cu care nu se bate încă nimeni (unu la unu). Când sunt mai mulți decât inamicii, îi
   * înconjoară. Dacă nu are loc la niciunul, rămâne în spatele celor care luptă (`queued`).
   */
  private findDuel(u: Unit, seen: { t: Target; g: number }[]): Target | null {
    const cost = ({ t, g }: { t: Target; g: number }) =>
      t.isBuilding ? g : g + CROWDED * (t === u.target ? t.attackers - 1.3 : t.attackers) - (t.target === u ? RIVAL : 0);
    // Cine a așteptat la rând se strecoară și într-un loc mai strâmt, ca acela al unuia care a căzut.
    if (u.queued) u.room = 0;
    u.queued = false;
    const full: Target[] = [];
    const hasRoom = ({ t, g }: { t: Target; g: number }) => {
      const side = g <= u.stats.range ? 0 : this.scout(u, t);
      if (side === null) {
        full.push(t);
        return false;
      }
      u.side = side;
      if (t !== u.target) u.room = ELBOW_ROOM;
      return true;
    };
    for (const c of seen.sort((a, b) => cost(a) - cost(b))) {
      if (full.length === SCOUTED) break;
      if (this.canEngage(u, c.t, c.g) && hasRoom(c)) return c.t;
    }
    // Cei mai liberi sunt toți în spatele altora: se bate cu cel de lângă el, oricâți ar fi deja pe el.
    const nearest = seen.sort((a, b) => a.g - b.g).find((c) => this.canEngage(u, c.t, c.g));
    if (!nearest) return null;
    u.queued = full.includes(nearest.t) || !hasRoom(nearest);
    return nearest.t;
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
      for (const b of this.buildings[p.slot]) {
        const g = this.gap(u, b);
        if ((inside || g <= aggro) && this.attackable(b)) buildings.push({ t: b, g });
      }
    }
    const byGap = (a: { g: number }, b: { g: number }) => a.g - b.g;
    // Mașinile de asediu (și eroul-mașină, Vitruvius) țintesc întâi clădirile.
    if (u.stats.unitClass === 'siege') {
      for (const c of buildings.sort(byGap)) if (this.canEngage(u, c.t, c.g)) return c.t;
    }
    const all = buildings;
    this.grid.query(u.x, u.y, aggro + 25, (o) => {
      if (o.owner === u.owner || !o.alive) return;
      const g = this.gap(u, o);
      if (g <= aggro) all.push({ t: o, g });
    });
    if (!isRangedUnit(u)) return this.findDuel(u, all);
    for (const c of all.sort(byGap)) if (this.canEngage(u, c.t, c.g)) return c.t;
    return null;
  }

  /**
   * True dacă unitatea poate lovi ținta: e deja în raza ei de tragere, sau poate merge până la ea.
   * O clădire apărată de altele nu poate fi lovită (de exemplu castelul, după ce o baracă a fost reclădită).
   */
  private canEngage(u: Unit, t: Target, gap: number): boolean {
    if (t.isBuilding && !this.attackable(t)) return false;
    if (isRangedUnit(u) && gap <= u.stats.range) return true;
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
    const d = length(dx, dy);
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
    } else if (!isRangedUnit(u)) {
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
        visual: u.stats.model === 'catapult' ? 'stone' : 'arrow',
        hero: isHeroKind(u.kind) ? u : undefined,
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
    const d = length(dx, dy);
    const stepLen = PROJECTILE_SPEED * dt;
    if (d <= stepLen + p.target.radius * 0.5) {
      p.alive = false;
      // Săgețile se opresc în parte în scuturile mari ale romanilor (specialitatea lor); pietrele, nu.
      const { civ, levels } = this.players[p.target.owner];
      const shield = p.visual === 'arrow' && !p.target.isBuilding ? arrowDamageTaken(civ, levels) : 1;
      this.dealDamage(p.target, p.damage * shield, p.owner, p.buildingMult, p.attackerClass, false, p.hero);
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
   * `source`: unitatea care lovește direct (atac de aproape, abilitate sau proiectilul unui erou). Dacă e un erou și dă lovitura de grație,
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
    if (source && isHeroKind(source.kind)) {
      if (source.alive) this.giveHeroXp(source, bounty);
    }
    // Eroii din apropiere primesc o parte și din ce ucide restul armatei (și celălalt erou).
    for (const i of HERO_INDEXES) {
      const hero = this.heroOf(by, i);
      if (hero && hero !== source && dist(hero, t) - t.radius <= HERO_LEVELS.allyXpRange) this.giveHeroXp(hero, bounty * HERO_LEVELS.allyXpShare);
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
      if (isHeroKind(t.kind)) {
        this.heroDown(t);
        this.events.push({ type: 'heroDied', slot: t.owner, hero: heroIndexOf(t.kind), by });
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

  /** Debug: eroul `hero` al jucătorului trece la nivelul următor (dacă e pe hartă; altfel crește doar nivelul păstrat). */
  debugHeroLevel(slot: number, hero: HeroIndex): void {
    const state = this.players[slot].heroes[hero];
    const h = this.heroOf(slot, hero);
    if (h?.alive) this.giveHeroXp(h, heroXpToNext(state.level) - state.xp);
    else {
      state.level++;
      state.xp = 0;
      this.events.push({ type: 'heroLevel', slot, hero, level: state.level });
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
   * Ține unitățile una lângă alta, nu una în alta: cine a intrat în altul se dă el înapoi, iar celălalt rămâne unde e.
   * Apoi le ține în afara clădirilor și pe teren de mers (culoare, piața din centru, terenul cetăților până la zidul din
   * spate), nu pe iarbă.
   */
  private separate(): void {
    const loose = (u: Unit) => u.stepX === 0 && u.stepY === 0 && isRangedUnit(u);
    this.near.clear();
    this.before.length = 0;
    for (const u of this.units) {
      this.before.push(u.x, u.y);
      if (u.alive) this.near.insert(u);
    }
    for (const u of this.units) {
      // Cine luptă nu se mută, deci e destul să se uite ceilalți la el.
      if (!u.alive || u.planted) continue;
      this.near.query(u.x, u.y, u.radius + WIDEST, (o) => {
        if (o === u || !o.alive || (!o.planted && o.id < u.id)) return;
        const allies = o.owner === u.owner;
        // Unitățile aliate din grupuri diferite trec una pe lângă alta (o formație nu blochează alta pe culoar).
        if (allies && o.formation !== u.formation && !(o.target && u.target)) return;
        let dx = o.x - u.x;
        let dy = o.y - u.y;
        let d = length(dx, dy);
        // Printre arcașii care stau pe loc se poate trece (vezi obstacles).
        const among = allies ? (loose(o) ? o : loose(u) ? u : null) : null;
        const touch = u.radius + o.radius;
        const min = !among ? touch : loose(u) && loose(o) ? touch * CLOSE_RANKS : among.radius * LOOSE_RANKS;
        if (d >= min) return;
        if (d < 0.01) {
          dx = Math.cos(u.id);
          dy = Math.sin(u.id);
          d = 1;
        }
        dx /= d;
        dy /= d;
        const deep = Math.min(min - d, SEPARATE_STEP);
        const mine = deep * this.yields(u, o, dx, dy);
        const theirs = deep - mine;
        // Doi aliați care vin unul spre altul se feresc fiecare spre dreapta lui: altfel ar rămâne cap în cap.
        const aside = allies && towards(u, dx, dy) && towards(o, -dx, -dy) ? deep / 2 : 0;
        u.x -= dx * mine + dy * aside;
        u.y -= dy * mine - dx * aside;
        o.x += dx * theirs + dy * aside;
        o.y += dy * theirs - dx * aside;
      });
    }
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.alive) continue;
      for (const p of this.players) {
        // Toate clădirile unei cetăți stau pe terenul ei.
        if (dist(u, p.castle) > BASE.groundRadius + u.radius) continue;
        for (const c of this.buildings[p.slot]) {
          if (!blocksWay(c)) continue;
          const dx = u.x - c.x;
          const dy = u.y - c.y;
          const d = length(dx, dy) || 1;
          const deep = c.radius + u.radius - d;
          if (deep < 1e-6) continue;
          // Cine merge nu intră în ziduri. Cine lupta pe ruine când a început reclădirea iese la pas și își caută alt loc.
          const out = Math.min(deep, Math.max(0, LEAVE_STEP - (u.stepX * dx + u.stepY * dy) / d));
          u.x += (dx / d) * out;
          u.y += (dy / d) * out;
          u.planted = false;
        }
      }
      if (u.planted) {
        u.held = false;
        continue;
      }
      const ground = clampToWalkable(u, u.radius);
      u.x = Math.max(u.radius, Math.min(WORLD_SIZE - u.radius, ground.x));
      u.y = Math.max(u.radius, Math.min(WORLD_SIZE - u.radius, ground.y));
      const back = (this.before[2 * i] - u.x) * u.stepX + (this.before[2 * i + 1] - u.y) * u.stepY;
      u.held = back > HELD * (u.stepX ** 2 + u.stepY ** 2);
    }
  }

  /**
   * Cât din depărtarea dintre două unități suprapuse face `u` (restul o face `o`, aflat față de ea la dx, dy): totul, dacă
   * ea a venit peste cealaltă; nimic, dacă stă și luptă. Când merg amândouă una spre alta, cea mai mare se mută mai puțin.
   */
  private yields(u: Unit, o: Unit, dx: number, dy: number): number {
    if (o.planted) return 1;
    // Soldații îi fac loc eroului lor.
    if (u.owner === o.owner && isHeroKind(u.kind) !== isHeroKind(o.kind)) return isHeroKind(u.kind) ? 0 : 1;
    const into = towards(u, dx, dy);
    const met = towards(o, -dx, -dy);
    if (into !== met) return into ? 1 : 0;
    return o.radius ** 2 / (u.radius ** 2 + o.radius ** 2);
  }

  /** Distanța dintre marginile a două entități. */
  private gap(a: { x: number; y: number; radius: number }, b: { x: number; y: number; radius: number }): number {
    return length(a.x - b.x, a.y - b.y) - a.radius - b.radius;
  }
}

/** Aurul primit de cine distruge fiecare fel de clădire. */
const BUILDING_BOUNTY: Record<Building['type'], number> = {
  castle: ECONOMY.castleBounty,
  tower: ECONOMY.towerBounty,
  barracks: ECONOMY.barracksBounty,
};

/** True dacă prin locul clădirii nu se poate trece: e în picioare, sau e o baracă la care se lucrează. */
function blocksWay(b: Building): boolean {
  return b.alive || (b.type === 'barracks' && (b as Barracks).rebuiltAt !== null);
}

/** True dacă unitatea a făcut pasul acesta spre (dx, dy). */
function towards(u: Unit, dx: number, dy: number): boolean {
  return u.stepX * dx + u.stepY * dy > 0;
}

/**
 * Dacă drumul drept de la `u` la (tx, ty) trece prin corpul clădirii `b` (cu `margin` în plus), întoarce un punct de pe
 * partea clădirii unde e deja unitatea; altfel null. Punctul e la `reach` × distanța minimă, iar pe măsură ce unitatea
 * înaintează se mută odată cu ea, deci unitatea ocolește clădirea pe margine.
 */
function sidestep(u: Vec & { radius: number }, b: Building, tx: number, ty: number, margin: number, reach: number): Vec | null {
  const dx = tx - u.x;
  const dy = ty - u.y;
  const len = length(dx, dy);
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
