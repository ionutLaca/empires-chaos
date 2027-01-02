import { CIV_BY_ID, UNIT_KINDS, heroIndexOf, isHeroKind, type CivId } from '../game/civs';
import { PACE } from '../game/config';
import { heroHpFactor } from '../game/heroes';
import type { Projectile, SimEvent, SpellCast, Target, Unit } from '../game/sim';
import { CAST_SECONDS, Simulation } from '../game/sim';
import type { MatchLike } from '../match';
import { PROJ_FIELDS, TARGET_TYPES, UNIT_FIELDS, applyPlayers, buildingAt, type ServerMsg, type Snapshot } from './protocol';

/**
 * Cu cât rămânem în urma serverului (0,16 secunde adevărate, scrise în timp de joc): desenăm mereu între două stări
 * deja primite, ca mișcarea să fie lină chiar dacă stările (9 pe secundă) sosesc neregulat.
 */
const RENDER_DELAY = 0.16 * PACE;

/**
 * Meciul în multiplayer, văzut din browser. Simularea adevărată rulează pe server; aici ținem o copie
 * (`sim`) pe care o umplem cu ce trimite serverul, ca HUD-ul, statisticile și grafica 3D să meargă
 * exact ca în jocul single-player. Copia nu face niciodată `step()`.
 */
export class NetMatch implements MatchLike {
  readonly sim: Simulation;
  readonly localSlot: number;
  readonly names: (string | null)[];
  /** În multiplayer nu există pauză sau viteză (meciul e comun); câmpurile există doar pentru interfață. */
  paused = false;
  speed = 1;
  /** Ce oameni sunt conectați acum, pe poziții. */
  online: boolean[] = [];
  /** Meciul nu mai merge pe server: camera s-a redeschis pentru revanșă. */
  closed = false;
  /** Se poate cere revanșa fără să așteptăm finalul (vezi Snapshot.rematch). */
  canRematch = false;

  private snaps: Snapshot[] = [];
  private clock = 0;
  private lastNow: number | null = null;
  private events: SimEvent[] = [];
  private readonly unitCache = new Map<number, Unit>();
  private readonly projCache = new Map<number, Projectile>();

  constructor(start: Extract<ServerMsg, { t: 'start' }>) {
    this.localSlot = start.you;
    this.names = start.names;
    this.sim = new Simulation({ civs: start.civs as CivId[], humanSlot: -1, humanSlots: start.humans, seed: 1 });
    this.sim.history.length = 0;
    this.sim.history.push(...start.history);
    this.receive(start.snap);
    this.clock = start.snap.time;
    this.render(start.snap, start.snap, 0);
  }

  /** Meciul s-a terminat, cu un câștigător sau oprit pentru revanșă. */
  get over(): boolean {
    return this.closed || this.sim.isOver;
  }

  /** `render` pune deja unitățile între două stări primite de la server, la momentul de acum. */
  get viewTime(): number {
    return this.sim.time;
  }

  receive(snap: Snapshot): void {
    applyPlayers(this.sim, snap);
    this.online = snap.players.map((p) => p.online);
    this.canRematch = !!snap.rematch;
    this.events.push(...snap.events);
    // Desenul e cu RENDER_DELAY în urma serverului, deci vrăjile rămân în listă cu atât mai mult.
    this.sim.casts = [...this.sim.casts.filter((c) => snap.time - c.time <= CAST_SECONDS + RENDER_DELAY), ...this.newCasts(snap)];
    this.snaps.push(snap);
    if (this.snaps.length > 8) this.snaps.shift();
  }

  /**
   * Vrăjile dintr-o stare primită, pe unitățile desenate aici, ca efectul să meargă odată cu ele. Cine a murit de
   * vrajă nu mai e în stare, dar e încă desenat; cine abia a apărut nu e încă desenat, dar e în stare.
   */
  private newCasts(snap: Snapshot): SpellCast[] {
    if (!snap.casts) return [];
    const inSnap = indexById(snap.units, UNIT_FIELDS);
    const find = (ref: number): Target | undefined => {
      if (ref < 0) return buildingAt(this.sim, ref);
      const i = inSnap.get(ref);
      if (this.unitCache.has(ref) || i === undefined) return this.unitCache.get(ref);
      const [id, owner, kindIdx, x, y] = snap.units.slice(i, i + UNIT_FIELDS);
      return Object.assign(this.unitFor(id, owner, kindIdx), { x, y });
    };
    return snap.casts.flatMap(([priestId, ...refs]) => {
      const priest = find(priestId);
      if (!priest || priest.isBuilding) return [];
      return [{ priest, time: snap.time, targets: refs.map(find).filter((t) => t !== undefined) }];
    });
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** Apelat la fiecare cadru: avansăm ceasul local și desenăm starea interpolată. */
  advance(now = performance.now()): void {
    const dt = this.lastNow === null ? 0 : Math.min(0.25, (now - this.lastNow) / 1000);
    this.lastNow = now;
    const latest = this.snaps[this.snaps.length - 1];
    if (!latest) return;
    if (this.over) {
      // Meciul s-a terminat: arătăm direct starea finală.
      this.clock = latest.time;
      this.render(latest, latest, 0);
      return;
    }
    this.clock += dt * PACE;
    // Ceasul local urmărește serverul cu o mică întârziere; dacă o ia razna (tab în fundal), sare direct.
    const target = latest.time - RENDER_DELAY;
    if (Math.abs(this.clock - target) > 0.5) this.clock = target;
    else this.clock += (target - this.clock) * 0.05;

    let a = this.snaps[0];
    let b = latest;
    for (let i = 0; i + 1 < this.snaps.length; i++) {
      if (this.snaps[i].time <= this.clock && this.snaps[i + 1].time >= this.clock) {
        a = this.snaps[i];
        b = this.snaps[i + 1];
        break;
      }
    }
    const span = b.time - a.time;
    const alpha = span > 0 ? Math.max(0, Math.min(1, (this.clock - a.time) / span)) : 1;
    this.render(a, b, alpha);
  }

  /** Construiește `sim.units` și `sim.projectiles` între două stări (alpha 0 = a, 1 = b). */
  private render(a: Snapshot, b: Snapshot, alpha: number): void {
    this.sim.time = a.time + (b.time - a.time) * alpha;
    const lerp = (x: number, y: number) => x + (y - x) * alpha;

    const prevUnits = indexById(a.units, UNIT_FIELDS);
    const units: Unit[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < b.units.length; i += UNIT_FIELDS) {
      const [id, owner, kindIdx, x, y, hp, flash, tx, ty] = b.units.slice(i, i + UNIT_FIELDS);
      const j = prevUnits.get(id);
      const u = this.unitFor(id, owner, kindIdx);
      u.x = j === undefined ? x : lerp(a.units[j + 3], x);
      u.y = j === undefined ? y : lerp(a.units[j + 4], y);
      u.hp = hp;
      // Viața maximă a eroului crește cu nivelul (nivelul vine cu datele jucătorului).
      if (isHeroKind(u.kind)) u.maxHp = u.stats.hp * heroHpFactor(this.sim.players[owner].heroes[heroIndexOf(u.kind)].level);
      u.attackFlash = flash ? 0.1 : 0;
      u.target = tx < 0 ? null : ({ x: tx, y: ty } as Unit);
      units.push(u);
      seen.add(id);
    }
    for (const id of this.unitCache.keys()) if (!seen.has(id)) this.unitCache.delete(id);
    this.sim.units = units;

    const prevProj = indexById(a.proj, PROJ_FIELDS);
    const projectiles: Projectile[] = [];
    const seenProj = new Set<number>();
    for (let i = 0; i < b.proj.length; i += PROJ_FIELDS) {
      const [id, x, y, ox, oy, tx, ty, targetType, stone, source] = b.proj.slice(i, i + PROJ_FIELDS);
      const j = prevProj.get(id);
      const p = this.projFor(id);
      p.x = j === undefined ? x : lerp(a.proj[j + 1], x);
      p.y = j === undefined ? y : lerp(a.proj[j + 2], y);
      p.originX = ox;
      p.originY = oy;
      p.target = (
        targetType === 0
          ? { isBuilding: false, x: j === undefined ? tx : lerp(a.proj[j + 5], tx), y: j === undefined ? ty : lerp(a.proj[j + 6], ty) }
          : { isBuilding: true, type: TARGET_TYPES[targetType], x: tx, y: ty }
      ) as Projectile['target'];
      p.visual = stone ? 'stone' : 'arrow';
      p.source = source === 0 ? 'unit' : source === 1 ? 'castle' : 'tower';
      projectiles.push(p);
      seenProj.add(id);
    }
    for (const id of this.projCache.keys()) if (!seenProj.has(id)) this.projCache.delete(id);
    this.sim.projectiles = projectiles;
  }

  /** Același obiect pentru aceeași unitate de la un cadru la altul (grafica ține minte direcția și animația). */
  private unitFor(id: number, owner: number, kindIdx: number): Unit {
    let u = this.unitCache.get(id);
    if (!u) {
      const kind = UNIT_KINDS[kindIdx];
      const stats = CIV_BY_ID[this.sim.players[owner].civ.id].units[kind];
      u = {
        isBuilding: false,
        id,
        owner,
        kind,
        stats,
        x: 0,
        y: 0,
        hp: stats.hp,
        maxHp: stats.hp,
        radius: stats.radius,
        alive: true,
        cooldown: 0,
        retargetIn: 0,
        target: null,
        targetBase: owner,
        path: [],
        waypoint: 0,
        segmentStart: { x: 0, y: 0 },
        laneOffset: 0,
        attackFlash: 0,
        buffs: [],
        aura: null,
        abilityReadyAt: [],
        formation: null,
        rank: { back: 0, side: 0 },
        stepX: 0,
        stepY: 0,
        held: false,
        planted: false,
        side: 0,
        queued: false,
        room: 0,
        attackers: 0,
      };
      this.unitCache.set(id, u);
    }
    return u;
  }

  private projFor(id: number): Projectile {
    let p = this.projCache.get(id);
    if (!p) {
      p = { id, owner: 0, x: 0, y: 0, originX: 0, originY: 0, target: null!, damage: 0, attackerClass: null, buildingMult: 1, source: 'unit', visual: 'arrow', alive: true };
      this.projCache.set(id, p);
    }
    return p;
  }
}

/** id → poziția în lista plată de numere. */
function indexById(flat: number[], fields: number): Map<number, number> {
  const m = new Map<number, number>();
  for (let i = 0; i < flat.length; i += fields) m.set(flat[i], i);
  return m;
}
