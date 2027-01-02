import * as THREE from 'three';
import { heroIndexOf, isHeroKind, type CivId, type UnitKind } from '../../game/civs';
import type { Simulation, Unit } from '../../game/sim';
import { wx, wz } from '../coords';
import type { Eye } from './eye';
import type { Clip, SoldierInfo } from './pack';
import { Soldiers, type SoldierModel } from './soldiers';

/** Trecerea de la o mișcare la alta (secunde). */
const BLEND = 0.15;
/** Căderea ține cel mult FALL; corpul stă apoi pe sol, iar după REST începe să intre în pământ (secunde). */
const FALL = 1.3;
const REST = 2;
/** Sub viteza TROT, caii trec din galop la trap; peste GALLOP, înapoi la galop. */
const TROT = 64;
const GALLOP = 72;
/** Puțin deasupra solului, ca tălpile să nu clipească prin drum. */
const FEET = 0.6;
/**
 * Al doilea erou al fiecărui imperiu nu are model propriu în pachet: e desenat cu modelul unei unități a imperiului
 * (`lookLike` din heroes.ts), de atâtea ori mai mare, ca să se deosebească de soldați (are și inelul auriu și eticheta).
 */
const LOOK_SCALE = 1.35;

/** Ce ținem minte despre mișcările fiecărei unități. */
interface Motion {
  clip: Clip;
  /** Cadrul desenat ultima oară; cel din care a început trecerea la mișcarea de acum și cât a trecut de atunci. */
  shown: number;
  from: number;
  blend: number;
  /** Câte cicluri de mers a făcut. */
  steps: number;
  /** Secundele de la ultima lovitură și cât trece de la o lovitură la alta. */
  sinceHit: number;
  every: number;
  hitting: boolean;
}

/** Unde se desenează o unitate și cum se mișcă; le calculează UnitsView. */
export interface Stance {
  x: number;
  y: number;
  heading: number;
  moving: boolean;
  /** Viteza, netezită (pe secundă), și drumul făcut de la cadrul trecut. */
  speed: number;
  moved: number;
}

/**
 * Unitățile desenate cu modelele istorice animate. Cât timp un imperiu nu are modele (`use`), `draw` întoarce false și
 * unitățile lui se desenează cu formele simple.
 */
export class Army {
  readonly group = new THREE.Group();
  private readonly soldiers = new Map<string, Soldiers>();
  private readonly motions = new Map<number, Motion>();
  private clock = 0;

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly pose = new THREE.Vector3();
  private readonly size = new THREE.Vector3(1, 1, 1);

  constructor(
    private readonly sim: Simulation,
    private readonly eye: Eye,
  ) {}

  /** Modelele unui imperiu; de acum, unitățile lui se desenează cu ele. */
  use(civ: CivId, models: SoldierModel[]): void {
    for (const model of models) {
      const key = `${civ}:${model.kind}`;
      this.drop(key);
      const soldiers = new Soldiers(model, this.eye);
      this.soldiers.set(key, soldiers);
      this.group.add(soldiers.mesh);
    }
  }

  /** Renunță la modele: toate unitățile se desenează iar cu formele simple. */
  clear(): void {
    for (const key of [...this.soldiers.keys()]) this.drop(key);
  }

  private drop(key: string): void {
    const soldiers = this.soldiers.get(key);
    if (!soldiers) return;
    this.group.remove(soldiers.mesh);
    soldiers.dispose();
    this.soldiers.delete(key);
  }

  private of(owner: number, kind: UnitKind): Soldiers | undefined {
    const civ = this.sim.players[owner].civ;
    // Eroii fără model propriu (vezi LOOK_SCALE) iau modelul unității pe care o amintesc.
    const look = isHeroKind(kind) ? civ.heroes[heroIndexOf(kind)].lookLike : undefined;
    return this.soldiers.get(`${civ.id}:${look ?? kind}`);
  }

  /** De câte ori e mai mare modelul unității decât cel din pachet (1, în afară de eroii fără model propriu). */
  scaleOf(owner: number, kind: UnitKind): number {
    return isHeroKind(kind) && this.sim.players[owner].civ.heroes[heroIndexOf(kind)].lookLike ? LOOK_SCALE : 1;
  }

  begin(dt: number): void {
    this.clock += dt;
    for (const s of this.soldiers.values()) s.begin();
  }

  /** Mărimile modelului unei unități, sau null dacă unitatea are încă forma simplă. */
  info(u: Unit): SoldierInfo | null {
    return this.of(u.owner, u.kind)?.model.info ?? null;
  }

  /** Desenează o unitate vie. */
  draw(u: Unit, stance: Stance, dt: number, color: THREE.Color): boolean {
    const soldiers = this.of(u.owner, u.kind);
    if (!soldiers) return false;
    const { info } = soldiers.model;
    const scale = this.scaleOf(u.owner, u.kind);
    const usual = u.stats.attackCooldown;
    let m = this.motions.get(u.id);
    if (!m) {
      // Pașii încep din locuri diferite, ca soldații să nu meargă toți la fel.
      m = { clip: 'idle', shown: 0, from: 0, blend: 1, steps: (u.id * 0.37) % 1, sinceHit: Infinity, every: usual, hitting: false };
      this.motions.set(u.id, m);
    }

    m.sinceHit += dt;
    let early = false;
    const hitting = u.attackFlash > 0;
    if (hitting && !m.hitting) {
      early = m.clip === 'attack' && m.sinceHit < m.every * 0.9;
      // Bonusurile schimbă ritmul loviturilor, așa că îl luăm de la ultimele două, dacă sunt din aceeași luptă.
      m.every = m.sinceHit < usual * 1.5 ? Math.max(m.sinceHit, usual / 2) : usual;
      m.sinceHit = 0;
    }
    m.hitting = hitting;

    const trot = info.trot !== undefined && stance.speed < (m.clip === 'trot' ? GALLOP : TROT);
    // Preoții care vindecă nu au un inamic în față, dar ridică și ei mâinile spre cer la fiecare vrajă.
    const busy = (u.target || u.stats.spell) && m.sinceHit < usual * 1.5;
    const clip: Clip = stance.moving ? (trot ? 'trot' : 'walk') : busy ? 'attack' : 'idle';
    if (clip !== m.clip || early) {
      m.from = m.shown;
      m.clip = clip;
      m.blend = 0;
    }
    if (stance.moving) {
      const stride = (trot ? info.trot! : info.stride) * scale;
      const natural = stride / soldiers.seconds(clip);
      // La viteză mai mică decât cea pentru care e făcută mișcarea, pașii sunt și mai mici, nu doar mai rari.
      m.steps += stance.moved / (stride * Math.sqrt(THREE.MathUtils.clamp(stance.speed / natural, 0.5, 1.5)));
    }

    soldiers.pose(clip, this.phase(soldiers, u, m), this.pose);
    m.shown = this.pose.z > 0.5 ? this.pose.y : this.pose.x;
    if (m.blend < 1) {
      m.blend = Math.min(1, m.blend + dt / BLEND);
      this.pose.set(m.from, m.shown, m.blend);
    }
    this.place(stance.x, stance.y, stance.heading, 0, scale);
    soldiers.add(this.m, color, this.pose);
    return true;
  }

  /** Desenează o unitate care tocmai a murit, de `t` secunde: cade, stă puțin pe sol, apoi intră în pământ. */
  drawDead(owner: number, kind: UnitKind, x: number, y: number, heading: number, t: number, color: THREE.Color): boolean {
    const soldiers = this.of(owner, kind);
    if (!soldiers) return false;
    this.place(x, y, heading, Math.max(0, t - REST) * 12, this.scaleOf(owner, kind));
    soldiers.add(this.m, color, soldiers.pose('death', t / Math.min(FALL, soldiers.seconds('death')), this.pose));
    return true;
  }

  forget(id: number): void {
    this.motions.delete(id);
  }

  end(): void {
    for (const s of this.soldiers.values()) s.end();
  }

  /** Cât a trecut din mișcarea de acum (1 = o dată toată). */
  private phase(soldiers: Soldiers, u: Unit, m: Motion): number {
    if (m.clip === 'walk' || m.clip === 'trot') return m.steps;
    // Dacă următoarea lovitură întârzie, așteaptă cu arma ridicată.
    if (m.clip === 'attack') return soldiers.model.info.hit + Math.min(m.sinceHit / m.every, 0.97);
    // Fiecare respiră în ritmul lui, nu toți odată.
    return this.clock / soldiers.seconds('idle') + (u.id % 17) / 17;
  }

  /** Modelele privesc spre +Z; `heading` e unghiul din simulare (0 = spre +X). */
  private place(x: number, y: number, heading: number, sink = 0, scale = 1): void {
    this.p.set(wx(x), FEET - sink, wz(y));
    this.q.setFromAxisAngle(UP, Math.PI / 2 - heading);
    this.m.compose(this.p, this.q, this.size.setScalar(scale));
  }
}

const UP = new THREE.Vector3(0, 1, 0);
