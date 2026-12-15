import { AiPlayer, PERSONALITIES, type Personality } from './ai';
import { BUILDING_DAMAGE_MULT, CASTLE, FIRST_WAVE_DELAY, PROJECTILE_SPEED, WAVE_INTERVAL, WORLD_SIZE, waveComposition } from './config';
import { CIV_BY_ID, isRangedKind, type CivDef, type CivId, type UnitClass, type UnitKind, type UnitStats } from './civs';
import { counterMultiplier } from './counters';
import { ECONOMY, EFFECTS, UPGRADE_BY_ID, emptyLevels, reinforcementCost, upgradeLevel, type UpgradeId, type UpgradeLevels } from './economy';
import { CASTLE_POS, CENTER_NODE, LANE_EDGES, NODES, dist, distToSegment, laneRoute, laneTargets, pathLength, shortestPath, type Vec } from './map';
import { Rng } from './rng';
import { SpatialGrid } from './spatial';

// Simularea jocului, fără nicio legătură cu grafica. Partea 3D (Three.js) doar desenează starea de aici,
// așa că logica poate fi testată și rulată mai repede decât timpul real.

export interface Castle {
  isCastle: true;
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

export interface Unit {
  isCastle: false;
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
  /** Formația din care face parte (doar cu upgrade-ul „Battle Formations”); null = merge pe cont propriu. */
  formation: Formation | null;
  /** Locul unității în formație, față de punctul de conducere: câți pași în spate și câți în lateral. */
  rank: { back: number; side: number };
}

/** Ce are nevoie cineva ca să meargă pe culoare: o unitate sau punctul de conducere al unei formații. */
interface Walker {
  id: number;
  /** Raza (0 pentru punctul de conducere al unei formații). */
  radius: number;
  owner: number;
  x: number;
  y: number;
  targetBase: number;
  path: Vec[];
  waypoint: number;
  segmentStart: Vec;
  laneOffset: number;
}

/**
 * O formație de luptă: grupul trimis pe un culoar într-un val, cu upgrade-ul „Battle Formations”.
 * Un punct de conducere (invizibil) merge pe mijlocul culoarului, cu pasul celui mai lent soldat,
 * iar fiecare soldat își ține locul în rânduri față de el: grele și pedestrași în față, arcașii în spate,
 * mașinile de asediu la urmă. Când cineva din grup luptă, toată formația se oprește și luptă împreună.
 */
export interface Formation extends Walker {
  /** Direcția de mers (radiani), rotită lin la cotituri ca rândurile să nu se rupă. */
  heading: number;
  members: Unit[];
  /** Câte secunde a așteptat formația (până acum) după cei rămași în urmă; 0 = nu așteaptă. */
  regroupTime: number;
  alive: boolean;
}

export type Target = Unit | Castle;

export interface Projectile {
  owner: number;
  x: number;
  y: number;
  /** De unde a pornit proiectilul (pentru grafică: traiectoria în arc). */
  originX: number;
  originY: number;
  target: Target;
  damage: number;
  /** Clasa unității care a tras (pentru counter-e); null pentru castele. */
  attackerClass: UnitClass | null;
  /** Multiplicatorul de daune dacă ținta e un castel. */
  buildingMult: number;
  fromCastle: boolean;
  /** Cum arată proiectilul: săgeată sau piatră (castelele și mașinile de asediu aruncă pietre). */
  visual: 'arrow' | 'stone';
  alive: boolean;
}

export interface PlayerState {
  slot: number;
  civ: CivDef;
  isHuman: boolean;
  castle: Castle;
  /** Personalitatea calculatorului (null pentru jucătorul uman). */
  personality: Personality | null;
  gold: number;
  /** Nivelul fiecărui upgrade cumpărat. */
  levels: UpgradeLevels;
  /** De câte ori a cumpărat un val în plus. */
  reinforcements: number;
  kills: number;
  unitsLost: number;
  eliminatedAt: number | null;
  /** Locul final (1 = câștigător), setat la eliminare sau la final. */
  place: number | null;
}

export type SimEvent =
  | { type: 'wave'; wave: number }
  | { type: 'castleDestroyed'; slot: number; by: number }
  | { type: 'upgrade'; slot: number; id: UpgradeId; level: number }
  | { type: 'reinforcements'; slot: number }
  | { type: 'gameOver'; winner: number };

export interface SimOptions {
  /** Civilizația fiecărei poziții (0..3). */
  civs: CivId[];
  /** Poziția jucătorului uman; -1 înseamnă că toți patru sunt controlați de calculator. */
  humanSlot: number;
  seed?: number;
  /** Personalitatea fiecărui calculator (pe poziții); implicit sunt amestecate la întâmplare. */
  personalities?: Personality[];
}

const MELEE_AGGRO = 150;
const RANGED_AGGRO_EXTRA = 60;
const LEASH_FACTOR = 1.6;
const RETARGET_INTERVAL = 0.4;
const WAYPOINT_REACHED = 14;
const SPAWN_SPACING = 18;
/** Cât de departe de drumul ei poate ajunge o unitate (urmărind inamici) până își alege alt culoar. */
const OFF_ROUTE = 80;

// Formații de luptă
/** Câte unități încap pe un rând al formației (culoarul e îngust). */
const RANK_WIDTH = 3;
const RANK_SPACING = 20;
/** Dacă un soldat (nu mașinile de asediu) e mai departe de atât de locul lui, formația îl așteaptă... */
const REGROUP_LAG = 40;
/** ...până ajunge la mai puțin de atât. */
const REGROUP_DONE = 15;
/** Un soldat care a ajuns mai departe de atât de formație (urmărind inamici) iese din ea. */
const LEAVE_FORMATION = 260;
/** Cât de repede se rotește formația la cotituri (radiani pe secundă). */
const TURN_RATE = 1.5;
/** Formația nu așteaptă la nesfârșit un soldat blocat (de exemplu în îmbulzeala unei lupte): după atâtea secunde pleacă. */
const REGROUP_MAX_WAIT = 3;
/** Ajunsă la atâta distanță de castelul țintă, formația se desface și toți atacă. */
const ASSAULT_DISTANCE = CASTLE.radius + 60;

export class Simulation {
  time = 0;
  wave = 0;
  nextWaveAt = FIRST_WAVE_DELAY;
  winner: number | null = null;
  readonly players: PlayerState[];
  units: Unit[] = [];
  projectiles: Projectile[] = [];
  formations: Formation[] = [];
  /** Evenimente noi de la ultima citire; interfața le golește cu takeEvents(). */
  private events: SimEvent[] = [];
  private nextUnitId = 1;
  private readonly rng: Rng;
  private readonly grid = new SpatialGrid<Unit>(WORLD_SIZE, 80);
  private readonly ais: AiPlayer[] = [];
  /** Pe culoarul din mijloc, după ce baza opusă cade, valurile merg pe rând spre stânga și spre dreapta. */
  private readonly middleTurn = [0, 0, 0, 0];

  constructor(opts: SimOptions) {
    if (opts.civs.length !== 4) throw new Error('The simulation needs exactly 4 civilizations');
    const seed = opts.seed ?? Date.now();
    this.rng = new Rng(seed);
    const personalities = opts.personalities ?? this.rng.shuffle(PERSONALITIES);
    this.players = opts.civs.map((civId, slot) => ({
      slot,
      civ: CIV_BY_ID[civId],
      isHuman: slot === opts.humanSlot,
      personality: slot === opts.humanSlot ? null : personalities[slot],
      gold: ECONOMY.startGold,
      levels: emptyLevels(),
      reinforcements: 0,
      castle: {
        isCastle: true,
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
      kills: 0,
      unitsLost: 0,
      eliminatedAt: null,
      place: null,
    }));
    for (const p of this.players) {
      if (p.personality) this.ais.push(new AiPlayer(p.slot, p.personality, new Rng(seed * 31 + p.slot * 7919 + 1)));
    }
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

  /** Costul următorului nivel al unui upgrade, sau null dacă nu se mai poate cumpăra. */
  upgradeCost(slot: number, id: UpgradeId): number | null {
    const p = this.players[slot];
    const def = UPGRADE_BY_ID[id];
    const level = upgradeLevel(p.levels, id);
    if (!p.castle.alive || this.isOver || level >= def.maxLevel) return null;
    return def.cost(level);
  }

  canBuy(slot: number, id: UpgradeId): boolean {
    const cost = this.upgradeCost(slot, id);
    return cost !== null && this.players[slot].gold >= cost;
  }

  /** Cumpără următorul nivel al unui upgrade. Întoarce false dacă nu se poate (aur insuficient, nivel maxim). */
  buy(slot: number, id: UpgradeId): boolean {
    const cost = this.upgradeCost(slot, id);
    const p = this.players[slot];
    if (cost === null || p.gold < cost) return false;
    p.gold -= cost;
    p.levels[id]++;
    if (id === 'fortify') {
      const extra = CASTLE.hp * EFFECTS.fortifyHpPerLevel;
      p.castle.maxHp += extra;
      p.castle.hp += extra;
    }
    this.events.push({ type: 'upgrade', slot, id, level: p.levels[id] });
    return true;
  }

  /** Costul unui val în plus („Reinforcements”), sau null dacă nu se poate cumpăra. */
  reinforcementCost(slot: number): number | null {
    if (!this.players[slot].castle.alive || this.isOver) return null;
    return reinforcementCost(this.wave);
  }

  /** Trimite imediat un val în plus, cu aceleași unități ca ultimul val normal. */
  callReinforcements(slot: number): boolean {
    const cost = this.reinforcementCost(slot);
    const p = this.players[slot];
    if (cost === null || p.gold < cost) return false;
    p.gold -= cost;
    p.reinforcements++;
    this.spawnPlayerWave(p, waveComposition(Math.max(0, this.wave - 1)));
    this.events.push({ type: 'reinforcements', slot });
    return true;
  }

  /** Daunele unei unități, cu upgrade-ul „Forged Weapons” (se aplică și unităților deja pe hartă). */
  unitDamage(u: Unit): number {
    return u.stats.damage * (1 + EFFECTS.attackPerLevel * this.players[u.owner].levels.attack);
  }

  /** Armura unei entități; la unități include upgrade-ul „Tempered Armor”. */
  armorOf(t: Target): number {
    return t.isCastle ? t.armor : t.stats.armor + EFFECTS.armorPerLevel * this.players[t.owner].levels.armor;
  }

  castleDamage(slot: number): number {
    return CASTLE.damage * (1 + EFFECTS.fortifyDamagePerLevel * this.players[slot].levels.fortify);
  }

  step(dt: number): void {
    if (this.isOver) return;
    this.time += dt;

    for (const p of this.players) if (p.castle.alive) p.gold += this.income(p.slot) * dt;
    for (const ai of this.ais) ai.update(this);

    if (this.time >= this.nextWaveAt) {
      this.spawnWave();
      this.wave++;
      this.nextWaveAt += WAVE_INTERVAL;
      this.events.push({ type: 'wave', wave: this.wave });
    }

    this.grid.clear();
    for (const u of this.units) if (u.alive) this.grid.insert(u);

    for (const f of this.formations) if (f.alive) this.updateFormation(f, dt);
    for (const u of this.units) if (u.alive) this.updateUnit(u, dt);
    for (const p of this.players) if (p.castle.alive) this.updateCastle(p.castle, dt);
    for (const pr of this.projectiles) if (pr.alive) this.updateProjectile(pr, dt);

    this.separate();

    this.units = this.units.filter((u) => u.alive);
    this.projectiles = this.projectiles.filter((p) => p.alive);
    this.formations = this.formations.filter((f) => f.alive);
  }

  // ---------------------------------------------------------------- valuri

  private spawnWave(): void {
    const comp = waveComposition(this.wave);
    for (const player of this.players) if (player.castle.alive) this.spawnPlayerWave(player, comp);
  }

  private spawnPlayerWave(player: PlayerState, comp: { melee: number; ranged: number }): void {
    for (const laneTarget of laneTargets(player.slot)) {
      const lane = this.laneFor(player.slot, laneTarget);
      if (lane) this.spawnGroup(player, lane.route, lane.targetBase, this.waveKinds(player, comp));
    }
  }

  /** Drumul pe care pleacă un grup nou pe culoarul spre `laneTarget`. */
  private laneFor(slot: number, laneTarget: number): { route: number[]; targetBase: number } | null {
    if (this.players[laneTarget].castle.alive) return { route: laneRoute(slot, laneTarget), targetBase: laneTarget };
    if (laneTarget === (slot + 2) % 4) {
      // Culoarul din mijloc, cu baza opusă distrusă: din centru, valurile o iau pe rând la stânga și la dreapta.
      const sides = [(slot + 1) % 4, (slot + 3) % 4].filter((s) => this.players[s].castle.alive);
      if (sides.length > 0) {
        const side = sides[this.middleTurn[slot]++ % sides.length];
        return { route: [slot, CENTER_NODE, side], targetBase: side };
      }
    }
    // Culoar de pe margine spre un vecin eliminat: unitățile trec prin baza lui, spre cel mai apropiat inamic.
    const targetBase = this.closestEnemyBase(slot, laneTarget);
    if (targetBase === null) return null;
    return { route: [...laneRoute(slot, laneTarget), ...shortestPath(laneTarget, targetBase).slice(1)], targetBase };
  }

  /** Unitățile unui grup de pe un culoar, de la cele din față la cele din spate. */
  private waveKinds(player: PlayerState, comp: { melee: number; ranged: number }): UnitKind[] {
    const { tier, levyMelee, levyRanged } = player.levels;
    return [
      ...Array<UnitKind>(tier >= 1 ? 1 : 0).fill('heavy'),
      ...Array<UnitKind>(comp.melee + levyMelee).fill('melee'),
      ...Array<UnitKind>(comp.ranged + levyRanged).fill('ranged'),
      ...Array<UnitKind>(tier >= 2 ? 1 : 0).fill('siege'),
    ];
  }

  private spawnGroup(player: PlayerState, route: number[], targetBase: number, kinds: UnitKind[]): void {
    const origin = CASTLE_POS[player.slot];
    const first = NODES[route[1]];
    const len = Math.hypot(first.x - origin.x, first.y - origin.y);
    const dir = { x: (first.x - origin.x) / len, y: (first.y - origin.y) / len };
    const start = CASTLE.radius + 16;
    if (player.levels.formation > 0 && kinds.length > 1) {
      this.spawnFormation(player, route, targetBase, kinds, origin, dir, start);
      return;
    }
    kinds.forEach((kind, i) => {
      // Unitățile grele și cei de corp la corp merg în față, arcașii și mașinile de asediu în spate.
      const row = Math.floor(i / 2);
      const ahead = start + (kinds.length / 2 - row) * SPAWN_SPACING;
      const offset = (i % 2 === 0 ? -1 : 1) * this.rng.range(4, 20);
      const u = this.createUnit(player.slot, kind, origin.x + dir.x * ahead - dir.y * offset, origin.y + dir.y * ahead + dir.x * offset);
      u.targetBase = targetBase;
      u.path = route.slice(1).map((n) => NODES[n]);
      u.segmentStart = origin;
      u.laneOffset = offset;
    });
  }

  /** Un grup care pleacă în formație: rânduri de câte RANK_WIDTH, cu un rând nou la fiecare tip de luptător. */
  private spawnFormation(player: PlayerState, route: number[], targetBase: number, kinds: UnitKind[], origin: Vec, dir: Vec, start: number): void {
    // Grele și pedestrași în față, arcașii în spate, mașinile de asediu la urmă (ordinea din waveKinds).
    const line = (k: UnitKind) => (k === 'siege' ? 2 : isRangedKind(k) ? 1 : 0);
    const ranks: { back: number; side: number }[] = [];
    let row = -1;
    let col = RANK_WIDTH;
    let rowSize = 0;
    kinds.forEach((kind, i) => {
      if (col >= RANK_WIDTH || (i > 0 && line(kind) !== line(kinds[i - 1]))) {
        row++;
        col = 0;
        // Câte unități are rândul ăsta (ultimul rând al unui tip poate fi incomplet: rămâne centrat).
        let same = 0;
        while (i + same < kinds.length && line(kinds[i + same]) === line(kind)) same++;
        rowSize = Math.min(RANK_WIDTH, same);
      }
      ranks.push({ back: row * RANK_SPACING, side: (col - (rowSize - 1) / 2) * RANK_SPACING });
      col++;
    });
    const depth = row * RANK_SPACING;
    const f: Formation = {
      id: this.nextUnitId++,
      owner: player.slot,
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
      alive: true,
    };
    kinds.forEach((kind, i) => {
      const pos = this.rankPosition(f, ranks[i]);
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
  private rankPosition(f: Formation, rank: { back: number; side: number }): Vec {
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
    const u: Unit = {
      isCastle: false,
      id: this.nextUnitId++,
      owner: slot,
      kind,
      stats,
      x,
      y,
      hp: stats.hp,
      maxHp: stats.hp,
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
      formation: null,
      rank: { back: 0, side: 0 },
    };
    this.units.push(u);
    return u;
  }

  // ---------------------------------------------------------------- unități

  private updateUnit(u: Unit, dt: number): void {
    u.cooldown -= dt;
    u.attackFlash = Math.max(0, u.attackFlash - dt);
    u.retargetIn -= dt;

    const aggro = isRangedKind(u.kind) ? u.stats.range + RANGED_AGGRO_EXTRA : MELEE_AGGRO;

    // Cum gândește o unitate, în ordinea priorităților:
    // 1. cel mai apropiat inamic (unitate sau castel) pe care îl vede: merge la el și îl atacă;
    // 2. dacă nu vede pe nimeni, dar urmărea deja pe cineva care n-a fugit prea departe, continuă urmărirea;
    // 3. altfel merge pe culoarul ei și atacă primul inamic care îi iese în cale.
    //    Dacă urmărirea a dus-o pe alt culoar, continuă pe culoarul unde a ajuns (vezi followPath).
    if (u.target && (!u.target.alive || this.gap(u, u.target) > aggro * LEASH_FACTOR)) u.target = null;
    if (u.retargetIn <= 0) {
      u.retargetIn = RETARGET_INTERVAL;
      u.target = this.findTarget(u, aggro) ?? (u.target?.alive ? u.target : null);
    }

    const t = u.target;
    if (t) {
      const gap = this.gap(u, t);
      if (gap <= u.stats.range) {
        if (u.cooldown <= 0) this.attack(u, t);
      } else {
        this.moveToward(u, t.x, t.y, u.stats.speed, dt);
      }
      return;
    }

    if (u.formation) {
      // În formație: își ține locul în rânduri (merge cu viteza lui până acolo).
      const pos = this.rankPosition(u.formation, u.rank);
      this.moveToward(u, pos.x, pos.y, u.stats.speed, dt);
      return;
    }
    this.followPath(u, u.stats.speed, dt);
  }

  // ---------------------------------------------------------------- formații

  private updateFormation(f: Formation, dt: number): void {
    f.members = f.members.filter((m) => m.alive && m.formation === f);
    // Cine a fugit prea departe (urmărind inamici) iese din formație și își continuă singur drumul.
    for (const m of f.members) {
      if (Math.hypot(m.x - f.x, m.y - f.y) > LEAVE_FORMATION) this.leaveFormation(m);
    }
    f.members = f.members.filter((m) => m.formation === f);
    // Mașinile de asediu merg la urmă, în ritmul lor: formația nu le așteaptă.
    const marchers = f.members.filter((m) => m.kind !== 'siege');
    // Formația se desface când au rămas prea puțini sau când a ajuns la castelul inamic (asaltul se dă liber).
    const last = f.path[f.path.length - 1];
    const atCastle = f.waypoint === f.path.length - 1 && last && Math.hypot(last.x - f.x, last.y - f.y) < ASSAULT_DISTANCE;
    if (marchers.length < 2 || atCastle) {
      for (const m of f.members) this.leaveFormation(m);
      f.alive = false;
      return;
    }

    const fighting = f.members.some((m) => m.target !== null);
    let lag = 0;
    let speed = Infinity;
    for (const m of marchers) {
      const pos = this.rankPosition(f, m.rank);
      lag = Math.max(lag, Math.hypot(pos.x - m.x, pos.y - m.y));
      speed = Math.min(speed, m.stats.speed);
    }
    // Așteaptă soldații rămași în urmă (cu histerezis), dar nu la nesfârșit.
    if (fighting || lag < REGROUP_DONE) f.regroupTime = 0;
    else if (lag > REGROUP_LAG || f.regroupTime > 0) f.regroupTime += dt;
    const regrouping = f.regroupTime > 0 && f.regroupTime < REGROUP_MAX_WAIT;

    if (!fighting && !regrouping) {
      const before = { x: f.x, y: f.y };
      this.followPath(f, speed, dt);
      // Formația se întoarce lin spre direcția în care merge.
      const wp = f.path[f.waypoint];
      const aim = wp && Math.hypot(wp.x - f.x, wp.y - f.y) > 1 ? wp : null;
      if (aim && (f.x !== before.x || f.y !== before.y)) {
        const want = Math.atan2(aim.y - f.y, aim.x - f.x);
        let diff = want - f.heading;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        f.heading += Math.sign(diff) * Math.min(Math.abs(diff), TURN_RATE * dt);
      }
    }
    for (const m of f.members) {
      m.targetBase = f.targetBase;
      m.path = f.path;
      m.waypoint = f.waypoint;
    }
  }

  /** Unitatea iese din formație și merge mai departe pe cont propriu. */
  private leaveFormation(u: Unit): void {
    u.formation = null;
    u.laneOffset = 0;
    this.replan(u);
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
    this.moveToward(u, tx, ty, speed, dt);
  }

  /** True dacă unitatea a ajuns departe de drumul ei (de exemplu, urmărind un inamic pe alt culoar). */
  private isOffRoute(u: Walker): boolean {
    const wp = u.path[u.waypoint];
    return wp !== undefined && distToSegment(u, u.segmentStart, wp) > OFF_ROUTE;
  }

  /**
   * Alege un drum nou, de unde se află unitatea acum: pe culoarul cel mai apropiat de ea,
   * spre cea mai apropiată bază inamică încă în picioare (măsurat pe culoare).
   * Așa, o unitate care a urmărit un inamic pe alt culoar continuă lupta acolo, în loc să se întoarcă.
   */
  private replan(u: Walker): void {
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
      for (const p of this.players) {
        if (p.slot === u.owner || !p.castle.alive) continue;
        const nodes = shortestPath(end, p.slot);
        if (nodes.length === 0) continue;
        // La egalitate (de exemplu din centru, spre doi vecini la fel de departe), unitățile se împart după id.
        const len = dist(u, NODES[end]) + pathLength(nodes) + ((p.slot + u.id) % 4) * 0.01;
        if (len < bestLen) {
          bestLen = len;
          best = nodes;
        }
      }
    }
    u.waypoint = 0;
    u.segmentStart = { x: u.x, y: u.y };
    if (!best) {
      u.path = [];
      return;
    }
    u.targetBase = best[best.length - 1];
    u.path = best.map((n) => NODES[n]);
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
   * Cel mai apropiat inamic pe care îl vede unitatea (unitate sau castel, după distanța dintre margini).
   * Excepție: mașinile de asediu trag în castele de câte ori au unul în rază, fiindcă pentru asta există.
   */
  private findTarget(u: Unit, aggro: number): Target | null {
    const castle = this.nearestCastle(u, aggro);
    if (castle && u.kind === 'siege') return castle;
    let best: Target | null = castle;
    let bestGap = castle ? this.gap(u, castle) : aggro;
    this.grid.query(u.x, u.y, aggro + 25, (o) => {
      if (o.owner === u.owner || !o.alive) return;
      const g = this.gap(u, o);
      if (g < bestGap) {
        bestGap = g;
        best = o;
      }
    });
    return best;
  }

  private nearestCastle(u: Unit, aggro: number): Castle | null {
    let best: Castle | null = null;
    let bestGap = aggro;
    for (const p of this.players) {
      const c = p.castle;
      if (c.owner === u.owner || !c.alive) continue;
      const g = this.gap(u, c);
      if (g <= bestGap) {
        bestGap = g;
        best = c;
      }
    }
    return best;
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

  private attack(u: Unit, t: Target): void {
    u.cooldown = u.stats.attackCooldown;
    u.attackFlash = 0.12;
    const buildingMult = u.stats.buildingMult ?? BUILDING_DAMAGE_MULT;
    if (!isRangedKind(u.kind)) {
      this.dealDamage(t, this.unitDamage(u), u.owner, buildingMult, u.stats.unitClass);
    } else {
      this.projectiles.push({
        owner: u.owner,
        x: u.x,
        y: u.y,
        originX: u.x,
        originY: u.y,
        target: t,
        damage: this.unitDamage(u),
        attackerClass: u.stats.unitClass,
        buildingMult,
        fromCastle: false,
        visual: u.kind === 'siege' ? 'stone' : 'arrow',
        alive: true,
      });
    }
  }

  // ---------------------------------------------------------------- castele și proiectile

  private updateCastle(c: Castle, dt: number): void {
    c.cooldown -= dt;
    if (c.cooldown > 0) return;
    let best: Unit | null = null;
    let bestGap = CASTLE.range;
    this.grid.query(c.x, c.y, CASTLE.range + c.radius + 10, (o) => {
      if (o.owner === c.owner || !o.alive) return;
      const g = this.gap(c, o);
      if (g < bestGap) {
        bestGap = g;
        best = o;
      }
    });
    if (best) {
      c.cooldown = CASTLE.attackCooldown;
      this.projectiles.push({
        owner: c.owner,
        x: c.x,
        y: c.y,
        originX: c.x,
        originY: c.y,
        target: best,
        damage: this.castleDamage(c.owner),
        attackerClass: null,
        buildingMult: 1,
        fromCastle: true,
        visual: 'stone',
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
      this.dealDamage(p.target, p.damage, p.owner, p.buildingMult, p.attackerClass);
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
    if (t.isCastle) return buildingMult;
    return attackerClass ? counterMultiplier(attackerClass, t.stats.unitClass) : 1;
  }

  private dealDamage(t: Target, amount: number, by: number, buildingMult: number, attackerClass: UnitClass | null): void {
    if (!t.alive) return;
    t.hp -= amount * Simulation.armorMultiplier(this.armorOf(t)) * Simulation.damageMultiplier(attackerClass, t, buildingMult);
    if (t.hp > 0) return;
    t.hp = 0;
    t.alive = false;
    if (t.isCastle) {
      if (this.players[by].castle.alive) this.players[by].gold += ECONOMY.castleBounty;
      this.destroyCastle(t.owner, by);
    } else {
      this.players[by].kills++;
      this.players[by].gold += t.stats.bounty;
      this.players[t.owner].unitsLost++;
    }
  }

  private destroyCastle(slot: number, by: number): void {
    const player = this.players[slot];
    const remaining = this.aliveSlots().length;
    player.eliminatedAt = this.time;
    player.place = remaining + 1;
    // Fără castel, armata jucătorului eliminat se risipește.
    for (const u of this.units) if (u.owner === slot) u.alive = false;
    this.events.push({ type: 'castleDestroyed', slot, by });

    if (remaining <= 1) {
      const winner = this.aliveSlots()[0] ?? by;
      this.winner = winner;
      this.players[winner].place = 1;
      this.events.push({ type: 'gameOver', winner });
    }
  }

  // ---------------------------------------------------------------- coliziuni

  /** Împinge unitățile suprapuse una de alta și le ține în afara castelelor. */
  private separate(): void {
    this.grid.clear();
    for (const u of this.units) if (u.alive) this.grid.insert(u);
    for (const u of this.units) {
      if (!u.alive) continue;
      this.grid.query(u.x, u.y, 22, (o) => {
        if (o === u || !o.alive || o.id < u.id) return;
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
        const c = p.castle;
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
      u.x = Math.max(u.radius, Math.min(WORLD_SIZE - u.radius, u.x));
      u.y = Math.max(u.radius, Math.min(WORLD_SIZE - u.radius, u.y));
    }
  }

  /** Distanța dintre marginile a două entități. */
  private gap(a: { x: number; y: number; radius: number }, b: { x: number; y: number; radius: number }): number {
    return Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
  }
}
