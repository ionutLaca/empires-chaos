import * as THREE from 'three';
import { heroIndexOf, isHeroKind, isRangedUnit, type CivId, type HeroIndex, type UnitKind, type UnitModel } from '../game/civs';
import type { Vec } from '../game/map';
import type { Projectile, Simulation, Target, Unit } from '../game/sim';
import { wx, wz } from './coords';
import { Glide, StepClock } from './glide';
import { merge, paint, place, setInnerRadius } from './materials';
import { Army, type Stance } from './models/army';
import type { Eye } from './models/eye';
import { Spacing, type Body, type Solid } from './spacing';

const MAX_UNITS = 2500;
/** Preoții sunt puțini: câte unul pe culoar la un val, cel mult patru cu toată Conscription. */
const MAX_PRIESTS = 500;
const VISUAL_SCALE = 1.3;
const MAX_PROJECTILES = 1500;
/** La ce înălțime lovesc proiectilele o clădire. */
const TARGET_HEIGHT = { castle: 40, tower: 30, barracks: 14 };
/** Cel mult un erou pe jucător, deci câteva inele aurii sunt de ajuns. */
const MAX_HEROES = 16;
const SKIN = 0xe2b48a;
const STEEL = 0xb8bcc4;
const LEATHER = 0x6b4a2b;
const DARK = 0x2b2b2b;
const HORSE = 0x7a5230;
const WOOD = 0x8a6a42;
const DARK_WOOD = 0x5a4128;
const BONE = 0xe8dcc0;
const GOLD = 0xf0c040;
const WOOL = 0xefe9da;

/** Ce desenăm: modelul unității sau, la preoți, civilizația (fiecare imperiu are preotul lui, cu alt port). */
type LookId = Exclude<UnitModel, 'priest'> | CivId;
const LOOKS: LookId[] = ['infantry', 'archer', 'rider', 'brute', 'catapult'];

/** Raza din simulare pentru care e făcut fiecare model (o unitate mai mare e desenată proporțional mai mare). */
const MODEL_RADIUS: Record<UnitModel, number> = { infantry: 7, archer: 6, priest: 6, rider: 9, brute: 9, catapult: 10 };

/** Înălțimea barei de viață deasupra fiecărui model. */
const BAR_HEIGHT: Record<UnitModel, number> = { infantry: 33, archer: 33, priest: 37, rider: 42, brute: 40, catapult: 30 };

/** Preotul fiecărui imperiu are aceeași robă lungă (în culoarea jucătorului) și un toiag; diferă ce poartă și ce are toiagul în vârf. */
function priestGeometries(civ: CivId): { team: THREE.BufferGeometry; neutral: THREE.BufferGeometry } {
  /** O piesă din vârful toiagului, ținut drept, în mâna dreaptă. */
  const onStaff = (geo: THREE.BufferGeometry, y: number, x = 0, z = 0) => geo.translate(4.2 + x, y, 4.4 + z);
  const beard = (color: number, x: number) => paint(new THREE.ConeGeometry(2, 6.5, 7).rotateX(Math.PI).translate(x, 12, 0), color);
  const gear: Record<CivId, () => THREE.BufferGeometry[]> = {
    // Haruspexul: căciula înaltă și ascuțită a preoților etrusci și toiagul lor cu vârful răsucit (lituus).
    romani: () => [
      paint(new THREE.CylinderGeometry(3.6, 3.6, 0.7, 10).translate(0, 17.4, 0), WOOL),
      paint(new THREE.ConeGeometry(2.6, 8, 10).translate(0, 21.4, 0), WOOL),
      paint(onStaff(new THREE.TorusGeometry(2, 0.55, 5, 12, Math.PI * 1.5).rotateZ(-Math.PI / 2), 23.5, 2), GOLD),
    ],
    // Preotul lui Zalmoxis: căciula de pâslă a nobililor daci, barbă și un toiag înverzit, cu plante de leac.
    daci: () => [
      paint(place(new THREE.SphereGeometry(3, 10, 8).scale(1, 1.25, 1), 0, 18.6, 0), WOOL),
      beard(0x6d4a2c, 2.5),
      paint(onStaff(new THREE.DodecahedronGeometry(2.3, 0), 23), 0x4f9d3a),
      paint(onStaff(new THREE.DodecahedronGeometry(1.6, 0), 20.4, 1.1, 0.8), 0x6cbf4b),
    ],
    // Preotul lui Sekhmet: ras în cap, în in alb (altfel de departe seamănă cu arcașii), cu blana de leopard peste
    // umăr și discul de aur al zeiței pe toiag.
    egipteni: () => [
      paint(new THREE.CylinderGeometry(3.1, 5, 4.6, 10).translate(0, 11.6, 0), WOOL),
      paint(place(new THREE.TorusGeometry(4, 1.2, 6, 12), 0, 11.4, 0, Math.PI / 2 - 0.5, 0, 0), 0x9c6a2c),
      paint(onStaff(new THREE.CylinderGeometry(2.8, 2.8, 0.8, 14).rotateZ(Math.PI / 2), 23.6), GOLD),
    ],
    // Gothi: guler de blană, barbă albă și ciocanul lui Thor în vârful toiagului.
    vikingi: () => [
      paint(place(new THREE.TorusGeometry(3, 1.5, 6, 10), 0, 13, 0, Math.PI / 2, 0, 0), 0x5d4a3a),
      paint(new THREE.SphereGeometry(3.1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(-0.3, 16.4, 0), 0xe4e4e0),
      beard(0xe4e4e0, 3.7),
      paint(onStaff(new THREE.BoxGeometry(2.4, 3, 6.4), 22.5), STEEL),
    ],
    // Oracolul lui Poseidon (doar pentru teste): tridentul.
    atlanti: () => [-2, 0, 2].map((z) => paint(onStaff(new THREE.ConeGeometry(0.7, 5, 6), 23, 0, z), GOLD)),
  };
  return {
    // Roba până în pământ, cu mâneci largi (fără picioare la vedere).
    team: merge([
      new THREE.CylinderGeometry(2.7, 5.8, 13.5, 9).translate(0, 6.75, 0),
      place(new THREE.CylinderGeometry(0.9, 1.6, 5.5, 6), 2.6, 10.6, 3.6, 0, 0, Math.PI / 2 - 0.35),
    ]),
    neutral: merge([
      paint(new THREE.SphereGeometry(2.8, 10, 8).translate(0, 15.8, 0), SKIN),
      paint(onStaff(new THREE.CylinderGeometry(0.5, 0.5, 21, 6), 10.5), DARK_WOOD),
      ...gear[civ](),
    ]),
  };
}

/**
 * Modelele unităților, construite din forme simple. Fiecare model are două părți:
 * „team” (colorată în culoarea civilizației, per unitate) și „neutral” (cap, armă, cu culorile lor).
 * Modelul privește spre +X; partea stângă e spre -Z.
 */
function unitGeometries(look: LookId): { team: THREE.BufferGeometry; neutral: THREE.BufferGeometry } {
  switch (look) {
    case 'infantry':
      return {
        team: merge([
          new THREE.CylinderGeometry(4.2, 5.2, 10, 8).translate(0, 8, 0),
          // scut pe partea stângă
          place(new THREE.BoxGeometry(1.4, 9, 7), 3.5, 8.5, -5),
          // creasta coifului
          new THREE.BoxGeometry(5, 1.6, 1.2).translate(-0.5, 20.6, 0),
        ]),
        neutral: merge([
          paint(new THREE.SphereGeometry(3.1, 10, 8).translate(0, 16, 0), SKIN),
          paint(new THREE.SphereGeometry(3.4, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 16.6, 0), STEEL),
          // sabia în mâna dreaptă, îndreptată înainte
          paint(new THREE.BoxGeometry(11, 1, 1.4).translate(7, 9, 5), STEEL),
          paint(new THREE.BoxGeometry(1.4, 1.4, 3.5).translate(2, 9, 5), LEATHER),
          // picioare
          paint(new THREE.BoxGeometry(3, 3, 2.2).translate(0.5, 1.5, -2.2), DARK),
          paint(new THREE.BoxGeometry(3, 3, 2.2).translate(0.5, 1.5, 2.2), DARK),
        ]),
      };
    case 'archer':
      return {
        team: merge([
          // robă / tunică lungă
          new THREE.CylinderGeometry(2.8, 5.4, 12, 8).translate(0, 7, 0),
          // glugă
          new THREE.ConeGeometry(3.4, 4.5, 8).translate(-0.4, 19.5, 0),
        ]),
        neutral: merge([
          paint(new THREE.SphereGeometry(2.8, 10, 8).translate(0, 15.3, 0), SKIN),
          // arcul, vertical, ținut în față
          paint(place(new THREE.TorusGeometry(6, 0.5, 4, 14, Math.PI), 4.5, 11, -1.5, 0, 0, -Math.PI / 2), LEATHER),
          paint(new THREE.BoxGeometry(0.3, 12, 0.3).translate(4.5, 11, -1.5), 0xe8e0c8),
          // tolba cu săgeți, pe spate
          paint(place(new THREE.CylinderGeometry(1.3, 1.3, 8, 6), -3.6, 12, 1.5, 0, 0, 0.35), LEATHER),
          paint(new THREE.BoxGeometry(2.6, 2.6, 2).translate(0.3, 1.3, -1.8), DARK),
          paint(new THREE.BoxGeometry(2.6, 2.6, 2).translate(0.3, 1.3, 1.8), DARK),
        ]),
      };
    case 'rider':
      return {
        team: merge([
          // pătura de pe cal
          place(new THREE.CylinderGeometry(3.95, 3.95, 8, 8), -0.5, 10.4, 0, 0, 0, Math.PI / 2),
          // trunchiul călărețului
          new THREE.CylinderGeometry(2.6, 3.2, 7.5, 8).translate(-1, 17.5, 0),
          // scutul rotund, pe stânga
          place(new THREE.CylinderGeometry(3.4, 3.4, 0.8, 10), -0.5, 16.5, -3.6, Math.PI / 2, 0, 0),
        ]),
        neutral: merge([
          // calul: corp, picioare, gât, cap, coadă
          paint(place(new THREE.CylinderGeometry(3.6, 3.4, 15, 8), 0, 10, 0, 0, 0, Math.PI / 2), HORSE),
          paint(new THREE.BoxGeometry(1.7, 8, 1.7).translate(5, 4, -2.1), HORSE),
          paint(new THREE.BoxGeometry(1.7, 8, 1.7).translate(5, 4, 2.1), HORSE),
          paint(new THREE.BoxGeometry(1.7, 8, 1.7).translate(-5, 4, -2.1), HORSE),
          paint(new THREE.BoxGeometry(1.7, 8, 1.7).translate(-5, 4, 2.1), HORSE),
          paint(place(new THREE.BoxGeometry(3, 8, 3), 8.2, 14, 0, 0, 0, -0.55), HORSE),
          paint(place(new THREE.BoxGeometry(6, 2.8, 2.6), 11.3, 16.8, 0, 0, 0, -0.25), HORSE),
          paint(place(new THREE.BoxGeometry(1.2, 6.5, 1.2), -8.3, 8.5, 0, 0, 0, 0.45), DARK),
          // picioarele călărețului
          paint(new THREE.BoxGeometry(2.2, 5, 1.4).translate(-0.5, 12, -3.9), DARK),
          paint(new THREE.BoxGeometry(2.2, 5, 1.4).translate(-0.5, 12, 3.9), DARK),
          // capul și coiful
          paint(new THREE.SphereGeometry(2.6, 10, 8).translate(-1, 23.5, 0), SKIN),
          paint(new THREE.SphereGeometry(2.9, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(-1, 24, 0), STEEL),
          // lancea, ținută în dreapta, cu vârful înainte
          paint(place(new THREE.BoxGeometry(22, 0.8, 0.8), 6, 17.5, 3.6, 0, 0, -0.08), LEATHER),
          paint(place(new THREE.ConeGeometry(0.9, 3, 6), 17.4, 16.6, 3.6, 0, 0, -Math.PI / 2 - 0.08), STEEL),
        ]),
      };
    case 'brute':
      return {
        team: merge([
          new THREE.CylinderGeometry(5.2, 6.4, 12, 8).translate(0, 9.5, 0),
          // umerii lați
          new THREE.SphereGeometry(2.6, 8, 6).translate(0, 15, -5),
          new THREE.SphereGeometry(2.6, 8, 6).translate(0, 15, 5),
        ]),
        neutral: merge([
          paint(new THREE.SphereGeometry(3.5, 10, 8).translate(0.3, 19.5, 0), SKIN),
          // coif cu coarne
          paint(new THREE.SphereGeometry(3.8, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0.3, 20.2, 0), STEEL),
          paint(place(new THREE.ConeGeometry(0.9, 4.5, 6), 0.3, 23, -4.2, -0.9, 0, 0), BONE),
          paint(place(new THREE.ConeGeometry(0.9, 4.5, 6), 0.3, 23, 4.2, 0.9, 0, 0), BONE),
          // barba
          paint(new THREE.BoxGeometry(1.6, 3.4, 4).translate(3.2, 16.6, 0), 0xb5651d),
          // securea mare, în dreapta
          paint(place(new THREE.BoxGeometry(1, 16, 1), 5.5, 11, 6.2, 0, 0, -1.05), LEATHER),
          paint(new THREE.BoxGeometry(3.2, 6, 0.8).translate(12.4, 15, 6.2), STEEL),
          // centura și picioarele
          paint(new THREE.CylinderGeometry(6.1, 6.1, 1.6, 8).translate(0, 5.2, 0), LEATHER),
          paint(new THREE.BoxGeometry(3.6, 4, 2.8).translate(0.5, 2, -2.6), DARK),
          paint(new THREE.BoxGeometry(3.6, 4, 2.8).translate(0.5, 2, 2.6), DARK),
        ]),
      };
    case 'catapult':
      return {
        team: merge([
          // pânza întinsă peste partea din față a cadrului
          new THREE.BoxGeometry(6, 0.7, 9.6).translate(5.5, 6, 0),
          // steagul din spate
          new THREE.BoxGeometry(4, 3, 0.4).translate(-5.2, 14, -4.8),
        ]),
        neutral: merge([
          // cadrul: două grinzi lungi și două transversale
          paint(new THREE.BoxGeometry(18, 2, 1.6).translate(0, 4.5, -4.2), WOOD),
          paint(new THREE.BoxGeometry(18, 2, 1.6).translate(0, 4.5, 4.2), WOOD),
          paint(new THREE.BoxGeometry(1.6, 2, 8.4).translate(7.5, 4.5, 0), WOOD),
          paint(new THREE.BoxGeometry(1.6, 2, 8.4).translate(-7.5, 4.5, 0), WOOD),
          // stâlpii și bara de sus, de care se oprește brațul
          paint(new THREE.BoxGeometry(1.6, 9, 1.6).translate(1.5, 9, -4.2), WOOD),
          paint(new THREE.BoxGeometry(1.6, 9, 1.6).translate(1.5, 9, 4.2), WOOD),
          paint(new THREE.BoxGeometry(1.6, 1.6, 10).translate(1.8, 13.2, 0), DARK_WOOD),
          // brațul armat (tras înapoi), cu cupa și piatra
          paint(place(new THREE.BoxGeometry(15, 1.4, 1.4), -3, 7.6, 0, 0, 0, 0.12), DARK_WOOD),
          paint(new THREE.BoxGeometry(3.4, 1.6, 3.4).translate(-10.2, 7.4, 0), DARK_WOOD),
          paint(new THREE.DodecahedronGeometry(1.6, 0).translate(-10.2, 9.2, 0), 0x77736a),
          // roțile
          paint(place(new THREE.CylinderGeometry(3.2, 3.2, 1.2, 10), 6, 3.2, -5.4, Math.PI / 2, 0, 0), DARK_WOOD),
          paint(place(new THREE.CylinderGeometry(3.2, 3.2, 1.2, 10), 6, 3.2, 5.4, Math.PI / 2, 0, 0), DARK_WOOD),
          paint(place(new THREE.CylinderGeometry(3.2, 3.2, 1.2, 10), -6, 3.2, -5.4, Math.PI / 2, 0, 0), DARK_WOOD),
          paint(place(new THREE.CylinderGeometry(3.2, 3.2, 1.2, 10), -6, 3.2, 5.4, Math.PI / 2, 0, 0), DARK_WOOD),
          // bățul steagului
          paint(new THREE.BoxGeometry(0.5, 11, 0.5).translate(-7.3, 10.5, -4.8), DARK_WOOD),
        ]),
      };
    default:
      return priestGeometries(look);
  }
}

/** Peste viteza asta (pe secundă), o unitate oprită pornește; sub cealaltă, una care merge se oprește. */
const START = 14;
const STOP = 7;
/** Cât se mai desenează o unitate după ce a murit (secunde). */
const BURIAL = 2.9;
/** De la ce înălțime a modelului pleacă săgeata sau piatra (1 = creștetul). */
const RELEASE = 0.7;
/** Inelul eroului (față de raza lui): marginea dinafară și cât e de gros când camera e sus (vezi Eye.signs). */
const HERO_RING = { outer: 1.35, width: 0.35 };

/** Ce ținem minte despre fiecare unitate de la un cadru la altul. */
interface Tracked extends Stance, Body {
  at: Glide;
  /** Viteza, netezită: un pas mic, făcut ca să nu calce pe altcineva, nu înseamnă că merge. */
  vx: number;
  vy: number;
  /** Doar la formele simple: cât au săltat din mers. */
  phase: number;
}

/** Un proiectil: `dx`, `dy` și `height` sunt ale celui care l-a tras (mutarea lui de pe ecran și înălțimea mâinii). */
interface Shot {
  at: Glide;
  dx: number;
  dy: number;
  height: number | null;
  spear: boolean;
}

interface Dying {
  id: number;
  kind: UnitKind;
  model: UnitModel;
  owner: number;
  x: number;
  y: number;
  heading: number;
  t: number;
  scale: number;
}

/** Desenează toate unitățile, barele lor de viață și proiectilele, cu instancing (un singur apel per tip). */
export class UnitsView {
  readonly group = new THREE.Group();
  /** Modelele din meciul acesta, fiecare cu cele două părți ale lui și câte unități încap cel mult. */
  private readonly looks = new Map<LookId, { team: THREE.InstancedMesh; neutral: THREE.InstancedMesh; max: number; count: number }>();
  private readonly hpBg: THREE.InstancedMesh;
  private readonly hpFill: THREE.InstancedMesh;
  private readonly arrows: THREE.InstancedMesh;
  private readonly stones: THREE.InstancedMesh;
  /** Inelul auriu de sub fiecare erou, ca să se vadă ușor printre soldați. */
  private readonly heroRings: THREE.InstancedMesh;
  private signs = 1;
  /**
   * Eticheta de deasupra fiecărui erou (cheia: jucătorul și care dintre cei doi eroi), refăcută când se schimbă textul:
   * „Caesar Lv 7”, aurie, la eroii tăi; „Lv 7”, albă, la ai celorlalți (cine doar privește vede numele la toți).
   */
  private readonly levelLabels = new Map<string, { sprite: THREE.Sprite; text: string }>();
  private readonly tracked = new Map<number, Tracked>();
  private readonly lastSeen = new Map<number, Unit>();
  private readonly clock = new StepClock();
  private readonly spacing = new Spacing();
  private readonly shots = new Map<number, Shot>();
  private dying: Dying[] = [];
  private readonly civColors: THREE.Color[];

  // obiecte refolosite, ca să nu creăm gunoi la fiecare cadru
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);
  private readonly c = new THREE.Color();
  private readonly white = new THREE.Color(0xffffff);
  private readonly right = new THREE.Vector3();

  /** Unitățile cu modele istorice; cele care nu au încă modele se desenează cu formele simple de aici. */
  readonly army: Army;

  /** `localSlot`: jucătorul din fața ecranului (-1 dacă doar privește), ca să-și recunoască eroii. */
  constructor(
    private readonly sim: Simulation,
    private readonly eye: Eye,
    private readonly localSlot: number,
  ) {
    this.army = new Army(sim, eye);
    this.group.add(this.army.group);
    this.civColors = sim.players.map((p) => new THREE.Color(p.color));
    const make = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number, shadows = true) => {
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = shadows;
      this.group.add(mesh);
      return mesh;
    };
    const teamMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const neutralMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const addLook = (look: LookId, max: number) => {
      const geo = unitGeometries(look);
      const team = make(geo.team, teamMat, max);
      // inițializăm culorile per instanță
      team.setColorAt(0, this.white);
      this.looks.set(look, { team, neutral: make(geo.neutral, neutralMat, max), max, count: 0 });
    };
    for (const look of LOOKS) addLook(look, MAX_UNITS);
    for (const civ of new Set(sim.players.map((p) => p.civ.id))) addLook(civ, MAX_PRIESTS);

    const bar = new THREE.PlaneGeometry(1, 1);
    // „transparent” le trece după inelele transparente (ale eroilor și ale vrăjilor), care altfel le-ar colora.
    this.hpBg = make(bar, new THREE.MeshBasicMaterial({ color: 0x151515, depthWrite: false, transparent: true }), MAX_UNITS, false);
    this.hpFill = make(bar.clone(), new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false, transparent: true }), MAX_UNITS, false);
    this.hpFill.setColorAt(0, this.white);
    this.hpBg.renderOrder = 5;
    this.hpFill.renderOrder = 6;

    this.arrows = make(
      new THREE.CylinderGeometry(0.35, 0.35, 7, 4).rotateZ(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xf2ead6 }),
      MAX_PROJECTILES,
      false,
    );
    this.stones = make(new THREE.DodecahedronGeometry(2.4, 0), new THREE.MeshLambertMaterial({ color: 0x5a554c }), MAX_PROJECTILES);
    this.heroRings = make(
      new THREE.RingGeometry(HERO_RING.outer - HERO_RING.width, HERO_RING.outer, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd54a, transparent: true, opacity: 0.85, depthWrite: false }),
      MAX_HEROES,
      false,
    );
    this.heroRings.renderOrder = 4;
  }

  /** Pune o unitate de desenat în cadrul acesta, cu matricea din `this.m` și culoarea dată. */
  private draw(model: UnitModel, owner: number, color: THREE.Color): void {
    const look = this.looks.get(model === 'priest' ? this.sim.players[owner].civ.id : model)!;
    if (look.count >= look.max) return;
    const i = look.count++;
    look.team.setMatrixAt(i, this.m);
    look.neutral.setMatrixAt(i, this.m);
    look.team.setColorAt(i, color);
  }

  /**
   * `dt`: timpul de joc scurs de la cadrul trecut (secunde), pentru animații; `viewTime`: momentul care se desenează
   * (MatchLike.viewTime); `camera` e folosită pentru barele de viață; `solids`: clădirile prin care nu trece nimeni.
   */
  update(dt: number, camera: THREE.Camera, viewTime: number, solids: Solid[]): void {
    this.clock.update(this.sim, viewTime);
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    for (const look of this.looks.values()) look.count = 0;
    let bars = 0;
    let rings = 0;
    if (this.signs !== this.eye.signs) {
      this.signs = this.eye.signs;
      setInnerRadius(this.heroRings.geometry as THREE.RingGeometry, HERO_RING.outer - HERO_RING.width * this.signs);
    }
    for (const l of this.levelLabels.values()) l.sprite.visible = false;
    this.army.begin(dt);

    // Unitățile care au dispărut din simulare de la cadrul trecut au murit: le animăm căderea.
    const present = new Set<number>();
    for (const u of this.sim.units) present.add(u.id);
    for (const [id, u] of this.lastSeen) {
      if (!present.has(id)) {
        const t = this.tracked.get(id);
        this.dying.push({ id, kind: u.kind, model: u.stats.model, owner: u.owner, x: t?.x ?? u.x, y: t?.y ?? u.y, heading: t?.heading ?? 0, t: 0, scale: (u.radius / MODEL_RADIUS[u.stats.model]) * VISUAL_SCALE });
        this.tracked.delete(id);
        this.lastSeen.delete(id);
        this.army.forget(id);
      }
    }

    this.spacing.begin();
    for (const u of this.sim.units) {
      this.lastSeen.set(u.id, u);
      const t = this.track(u, dt);
      const info = this.army.info(u);
      if (info) {
        // Al doilea erou e desenat mai mare (LOOK_SCALE), deci ocupă și mai mult loc pe ecran.
        const scale = this.army.scaleOf(u.owner, u.kind);
        t.long = info.foot[0] * scale;
        t.wide = info.foot[1] * scale;
        this.spacing.add(t);
      } else {
        t.dx = t.dy = 0;
        t.x = t.at.x;
        t.y = t.at.y;
      }
    }
    this.spacing.settle(dt, solids);

    for (const u of this.sim.units) {
      const t = this.tracked.get(u.id)!;
      const { x, y } = t;
      let desired = t.heading;
      if (t.moving) desired = Math.atan2(t.vy, t.vx);
      else if (u.target) {
        // Se întoarce spre locul unde se vede ținta, nu spre cel din simulare (în multiplayer, ținta e doar un punct).
        const to = this.tracked.get((u.target as Unit).id) ?? u.target;
        desired = Math.atan2(to.y - y, to.x - x);
      }
      t.heading = lerpAngle(t.heading, desired, Math.min(1, dt * 10));
      if (t.moving) t.phase += dt * u.stats.speed * 0.4;

      const model = u.stats.model;
      // Catapulta nu sare când merge (are roți); în schimb se smucește înapoi când trage.
      // Modelele sunt puțin mai mari decât cercul de coliziune din simulare, ca să se vadă bine de sus.
      const scale = (u.radius / MODEL_RADIUS[model]) * VISUAL_SCALE;
      const bob = t.moving && model !== 'catapult' ? Math.abs(Math.sin(t.phase)) * (model === 'rider' ? 1.1 : 1.6) * scale : 0;
      const lunge = (u.attackFlash > 0 ? (isRangedUnit(u) ? (model === 'catapult' ? -2 : 0) : 2.5) : 0) * scale;
      this.p.set(wx(x) + Math.cos(t.heading) * lunge, bob, wz(y) + Math.sin(t.heading) * lunge);
      this.q.setFromAxisAngle(Y_AXIS, -t.heading);
      this.s.setScalar(scale);
      this.m.compose(this.p, this.q, this.s);
      this.c.copy(this.civColors[u.owner]);
      if (!this.army.draw(u, t, dt, this.c)) {
        if (u.attackFlash > 0) this.c.lerp(this.white, 0.55);
        this.draw(model, u.owner, this.c);
      }
      const info = this.army.info(u);
      const barHeight = info ? info.top * this.army.scaleOf(u.owner, u.kind) + 4 : (BAR_HEIGHT[model] / VISUAL_SCALE) * scale;

      if (isHeroKind(u.kind)) {
        // Eroul: inel auriu pe sol și bara de viață mereu vizibilă, mai lată.
        if (rings < MAX_HEROES) {
          this.p.set(wx(x), 4, wz(y));
          this.s.setScalar(u.radius * 1.9);
          this.m.compose(this.p, IDENTITY, this.s);
          this.heroRings.setMatrixAt(rings++, this.m);
        }
        const barY = barHeight + 4;
        if (bars < MAX_UNITS) this.addBar(bars++, wx(x), barY, wz(y), 22, 2.4, u.hp / u.maxHp, camera);
        const label = this.heroLabel(u.owner, heroIndexOf(u.kind));
        label.position.set(wx(x), barY + 6, wz(y));
        label.visible = true;
      } else if (u.hp < u.maxHp && bars < MAX_UNITS) {
        const wide = model === 'catapult' || model === 'rider';
        // Deasupra modelelor istorice, bara e mai mică: în luptă, soldații se văd printre bare.
        const [w, h] = info ? [wide ? 11 : 8, 1.1] : [wide ? 13 : 10, 1.6];
        this.addBar(bars++, wx(x), barHeight, wz(y), w, h, u.hp / u.maxHp, camera);
      }
    }

    // Căderea unităților moarte: se răstoarnă pe spate, apoi intră în pământ.
    this.dying = this.dying.filter((d) => (d.t += dt) < BURIAL);
    for (const d of this.dying) {
      this.c.copy(this.civColors[d.owner]).multiplyScalar(0.6);
      if (this.army.drawDead(d.owner, d.kind, d.x, d.y, d.heading, d.t, this.c)) continue;
      const fall = Math.min(1, d.t / 0.35);
      const sink = Math.max(0, d.t - 0.7) * 30 * d.scale;
      // Catapulta doar se înclină și se scufundă; restul se răstoarnă pe spate.
      const fallAngle = d.model === 'catapult' ? Math.PI / 10 : Math.PI / 2;
      this.e.set(0, -d.heading, fall * fallAngle, 'YZX');
      this.q.setFromEuler(this.e);
      this.p.set(wx(d.x), -sink, wz(d.y));
      this.s.setScalar(d.scale);
      this.m.compose(this.p, this.q, this.s);
      this.draw(d.model, d.owner, this.c);
    }

    this.army.end();
    for (const { team, neutral, count } of this.looks.values()) {
      for (const mesh of [team, neutral]) {
        mesh.count = count;
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (team.instanceColor) team.instanceColor.needsUpdate = true;
    }
    this.heroRings.count = rings;
    this.heroRings.instanceMatrix.needsUpdate = true;
    this.hpBg.count = bars;
    this.hpFill.count = bars;
    this.hpBg.instanceMatrix.needsUpdate = true;
    this.hpFill.instanceMatrix.needsUpdate = true;
    if (this.hpFill.instanceColor) this.hpFill.instanceColor.needsUpdate = true;

    this.updateProjectiles();
  }

  /** Locul unde se vede acum o unitate, vie sau abia căzută. Clădirile stau unde sunt în simulare. */
  seen(target: Target): Vec {
    if (target.isBuilding) return target;
    return this.tracked.get(target.id) ?? this.dying.find((d) => d.id === target.id) ?? target;
  }

  /** Locul din simulare al unei unități, netezit, și cât de repede se mișcă. */
  private track(u: Unit, dt: number): Tracked {
    let t = this.tracked.get(u.id);
    if (!t) {
      const { x, y } = u;
      t = { id: u.id, at: new Glide(x, y), x, y, dx: 0, dy: 0, long: 0, wide: 0, still: 0, heading: this.initialHeading(u), moving: false, speed: 0, moved: 0, vx: 0, vy: 0, phase: Math.random() * 10 };
      this.tracked.set(u.id, t);
    }
    const { x, y } = t.at;
    t.at.update(u.x, u.y, this.clock);
    const mx = t.at.x - x;
    const my = t.at.y - y;
    t.moved = Math.hypot(mx, my);
    if (dt > 0) {
      const k = 1 - Math.exp(-dt * 12);
      t.vx += (mx / dt - t.vx) * k;
      t.vy += (my / dt - t.vy) * k;
      t.speed = Math.hypot(t.vx, t.vy);
      // Pornește și se oprește la viteze diferite, ca să nu treacă întruna de la mers la stat pe loc.
      t.moving = t.speed > (t.moving ? STOP : START);
      t.still = t.moving ? 0 : t.still + dt;
    }
    return t;
  }

  private initialHeading(u: Unit): number {
    const wp = u.path[u.waypoint];
    return wp ? Math.atan2(wp.y - u.y, wp.x - u.x) : 0;
  }

  /** O bară de viață întoarsă spre cameră, care scade de la dreapta la stânga. */
  private addBar(i: number, x: number, y: number, z: number, w: number, h: number, frac: number, camera: THREE.Camera): void {
    const f = Math.max(0, Math.min(1, frac));
    this.p.set(x, y, z);
    const edge = Math.min(1, h * 0.6);
    this.s.set(w + edge, h + edge, 1);
    this.m.compose(this.p, camera.quaternion, this.s);
    this.hpBg.setMatrixAt(i, this.m);
    const shift = (-w / 2) * (1 - f);
    this.p.set(x + this.right.x * shift, y + this.right.y * shift, z + this.right.z * shift);
    this.s.set(Math.max(0.001, w * f), h, 1);
    this.m.compose(this.p, camera.quaternion, this.s);
    this.hpFill.setMatrixAt(i, this.m);
    this.hpFill.setColorAt(i, this.c.setHex(f > 0.6 ? 0x4cd137 : f > 0.3 ? 0xfbc531 : 0xe84118));
  }

  private updateProjectiles(): void {
    let arrows = 0;
    let stones = 0;
    const flying = new Set<number>();
    for (const pr of this.sim.projectiles) {
      flying.add(pr.id);
      let shot = this.shots.get(pr.id);
      if (!shot) this.shots.set(pr.id, (shot = this.shoot(pr)));
      else shot.at.update(pr.x, pr.y, this.clock);
      const { at } = shot;
      const goal = this.tracked.get((pr.target as Unit).id);
      const done = Math.hypot(at.x - pr.originX, at.y - pr.originY);
      const t = done / (done + Math.hypot(pr.target.x - at.x, pr.target.y - at.y) || 1);
      // Pleacă din mâna celui care a tras și ajunge la țintă, acolo unde se văd ele pe ecran.
      const x = at.x + shot.dx * (1 - t) + (goal?.dx ?? 0) * t;
      const z = at.y + shot.dy * (1 - t) + (goal?.dy ?? 0) * t;
      const tx = goal?.x ?? pr.target.x;
      const ty = goal?.y ?? pr.target.y;
      const total = Math.hypot(tx - pr.originX - shot.dx, ty - pr.originY - shot.dy) || 1;
      const siege = pr.visual === 'stone' && pr.source === 'unit';
      // Înălțimea de unde pleacă: din vârful donjonului, de pe turn, sau din mâna / catapulta unității.
      const h0 = pr.source === 'castle' ? 120 : pr.source === 'tower' ? 66 : (shot.height ?? (siege ? 9 : 8));
      const h1 = pr.target.isBuilding ? TARGET_HEIGHT[pr.target.type] : 6;
      const arc = total * (pr.source !== 'unit' ? 0.1 : siege ? 0.35 : 0.18);
      const y = h0 + (h1 - h0) * t + Math.sin(Math.PI * t) * arc;
      const heading = Math.atan2(ty - z, tx - x);
      const slope = (h1 - h0) / total + (Math.PI * arc * Math.cos(Math.PI * t)) / total;
      this.p.set(wx(x), y, wz(z));
      if (pr.visual === 'stone') {
        if (stones >= MAX_PROJECTILES) continue;
        this.q.identity();
        this.s.setScalar(siege ? 1.4 : 1);
        this.m.compose(this.p, this.q, this.s);
        this.stones.setMatrixAt(stones++, this.m);
      } else {
        if (arrows >= MAX_PROJECTILES) continue;
        this.e.set(0, -heading, Math.atan(slope), 'YZX');
        this.q.setFromEuler(this.e);
        this.s.setScalar(shot.spear ? 1.9 : 1);
        this.m.compose(this.p, this.q, this.s);
        this.arrows.setMatrixAt(arrows++, this.m);
      }
    }
    for (const id of this.shots.keys()) if (!flying.has(id)) this.shots.delete(id);
    this.arrows.count = arrows;
    this.stones.count = stones;
    this.arrows.instanceMatrix.needsUpdate = true;
    this.stones.instanceMatrix.needsUpdate = true;
  }

  /** Un proiectil abia plecat: găsește cine l-a tras (nu scrie în simulare; e cel mai aproape de locul de plecare). */
  private shoot(pr: Projectile): Shot {
    const shot: Shot = { at: new Glide(pr.x, pr.y, pr.originX, pr.originY), dx: 0, dy: 0, height: null, spear: false };
    if (pr.source !== 'unit') return shot;
    let nearest = 12;
    for (const u of this.sim.units) {
      const d = Math.hypot(u.x - pr.originX, u.y - pr.originY);
      if (d >= nearest || !isRangedUnit(u)) continue;
      const info = this.army.info(u);
      const t = this.tracked.get(u.id);
      if (!info || !t) continue;
      nearest = d;
      // Aruncătorii de sulițe ai vikingilor (și Ivar, desenat ca ei) aruncă sulițe, nu săgeți.
      const civ = this.sim.players[u.owner].civ;
      const look = isHeroKind(u.kind) ? civ.heroes[heroIndexOf(u.kind)].lookLike : u.kind;
      const height = info.top * this.army.scaleOf(u.owner, u.kind) * RELEASE;
      Object.assign(shot, { dx: t.dx, dy: t.dy, height, spear: look === 'ranged' && civ.id === 'vikingi' });
    }
    return shot;
  }

  /** Eticheta unui erou (o refacem doar când se schimbă textul, adică nivelul). */
  private heroLabel(owner: number, hero: HeroIndex): THREE.Sprite {
    const p = this.sim.players[owner];
    const level = p.heroes[hero].level;
    const mine = owner === this.localSlot;
    const named = mine || this.localSlot < 0;
    const text = named ? `${p.civ.heroes[hero].short} Lv ${level}` : `Lv ${level}`;
    const key = `${owner}:${hero}`;
    let l = this.levelLabels.get(key);
    if (l && l.text === text) return l.sprite;
    if (l) {
      l.sprite.material.map?.dispose();
      l.sprite.material.dispose();
      this.group.remove(l.sprite);
    }
    l = { sprite: makeLevelLabel(text, named ? LABEL_GOLD : LABEL_WHITE), text };
    this.levelLabels.set(key, l);
    this.group.add(l.sprite);
    return l.sprite;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
    for (const l of this.levelLabels.values()) {
      l.sprite.material.map?.dispose();
      l.sprite.material.dispose();
    }
    this.levelLabels.clear();
  }
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

const LABEL_GOLD = '#ffd54a';
const LABEL_WHITE = '#f4f1ea';

/** Un text mic, mereu cu fața spre cameră (numele și nivelul eroului). */
function makeLevelLabel(text: string, color: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = 'bold 56px system-ui, sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 28;
  canvas.width = w;
  canvas.height = 80;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#000';
  ctx.strokeText(text, w / 2, 40);
  ctx.fillStyle = color;
  ctx.fillText(text, w / 2, 40);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.renderOrder = 6;
  const h = 9;
  sprite.scale.set((h * w) / 80, h, 1);
  return sprite;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
const IDENTITY = new THREE.Quaternion();
