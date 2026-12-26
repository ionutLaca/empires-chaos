import * as THREE from 'three';
import { isRangedKind, type UnitModel } from '../game/civs';
import type { Simulation, Unit } from '../game/sim';
import { wx, wz } from './coords';
import { merge, paint, place } from './materials';

const MAX_UNITS = 2500;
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

const MODELS: UnitModel[] = ['infantry', 'archer', 'rider', 'brute', 'catapult'];

/** Raza din simulare pentru care e făcut fiecare model (o unitate mai mare e desenată proporțional mai mare). */
const MODEL_RADIUS: Record<UnitModel, number> = { infantry: 7, archer: 6, rider: 9, brute: 9, catapult: 10 };

/** Înălțimea barei de viață deasupra fiecărui model. */
const BAR_HEIGHT: Record<UnitModel, number> = { infantry: 33, archer: 33, rider: 42, brute: 40, catapult: 30 };

/**
 * Modelele unităților, construite din forme simple. Fiecare model are două părți:
 * „team” (colorată în culoarea civilizației, per unitate) și „neutral” (cap, armă, cu culorile lor).
 * Modelul privește spre +X; partea stângă e spre -Z.
 */
function unitGeometries(model: UnitModel): { team: THREE.BufferGeometry; neutral: THREE.BufferGeometry } {
  switch (model) {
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
  }
}

interface Tracked {
  x: number;
  y: number;
  heading: number;
  moving: boolean;
  phase: number;
}

interface Dying {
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
  private readonly team = {} as Record<UnitModel, THREE.InstancedMesh>;
  private readonly neutral = {} as Record<UnitModel, THREE.InstancedMesh>;
  private readonly hpBg: THREE.InstancedMesh;
  private readonly hpFill: THREE.InstancedMesh;
  private readonly arrows: THREE.InstancedMesh;
  private readonly stones: THREE.InstancedMesh;
  /** Inelul auriu de sub fiecare erou, ca să se vadă ușor printre soldați. */
  private readonly heroRings: THREE.InstancedMesh;
  /** Eticheta „Lv N” de deasupra fiecărui erou (una pe jucător, refăcută când crește nivelul). */
  private readonly levelLabels = new Map<number, { sprite: THREE.Sprite; level: number }>();
  private readonly tracked = new Map<number, Tracked>();
  private readonly lastSeen = new Map<number, Unit>();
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

  constructor(private readonly sim: Simulation) {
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
    for (const model of MODELS) {
      const geo = unitGeometries(model);
      this.team[model] = make(geo.team, teamMat, MAX_UNITS);
      this.neutral[model] = make(geo.neutral, neutralMat, MAX_UNITS);
      // inițializăm culorile per instanță
      this.team[model].setColorAt(0, this.white);
    }

    const bar = new THREE.PlaneGeometry(1, 1);
    this.hpBg = make(bar, new THREE.MeshBasicMaterial({ color: 0x151515, depthWrite: false }), MAX_UNITS, false);
    this.hpFill = make(bar.clone(), new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false }), MAX_UNITS, false);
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
      new THREE.RingGeometry(1, 1.35, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd54a, transparent: true, opacity: 0.85, depthWrite: false }),
      MAX_HEROES,
      false,
    );
    this.heroRings.renderOrder = 4;
  }

  /** dt = timpul de joc scurs (secunde), pentru animații; camera e folosită pentru barele de viață. */
  update(dt: number, camera: THREE.Camera): void {
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    const counts: Record<UnitModel, number> = { infantry: 0, archer: 0, rider: 0, brute: 0, catapult: 0 };
    let bars = 0;
    let rings = 0;
    for (const l of this.levelLabels.values()) l.sprite.visible = false;

    // Unitățile care au dispărut din simulare de la cadrul trecut au murit: le animăm căderea.
    const present = new Set<number>();
    for (const u of this.sim.units) present.add(u.id);
    for (const [id, u] of this.lastSeen) {
      if (!present.has(id)) {
        const t = this.tracked.get(id);
        this.dying.push({ model: u.stats.model, owner: u.owner, x: u.x, y: u.y, heading: t?.heading ?? 0, t: 0, scale: (u.radius / MODEL_RADIUS[u.stats.model]) * VISUAL_SCALE });
        this.tracked.delete(id);
        this.lastSeen.delete(id);
      }
    }

    for (const u of this.sim.units) {
      this.lastSeen.set(u.id, u);
      let t = this.tracked.get(u.id);
      if (!t) {
        t = { x: u.x, y: u.y, heading: this.initialHeading(u), moving: false, phase: Math.random() * 10 };
        this.tracked.set(u.id, t);
      }
      const dx = u.x - t.x;
      const dy = u.y - t.y;
      const moved = Math.hypot(dx, dy);
      t.moving = dt > 0 && moved > u.stats.speed * dt * 0.3;
      let desired = t.heading;
      if (t.moving) desired = Math.atan2(dy, dx);
      else if (u.target) desired = Math.atan2(u.target.y - u.y, u.target.x - u.x);
      t.heading = lerpAngle(t.heading, desired, Math.min(1, dt * 10));
      t.x = u.x;
      t.y = u.y;
      if (t.moving) t.phase += dt * u.stats.speed * 0.4;

      const model = u.stats.model;
      // Catapulta nu sare când merge (are roți); în schimb se smucește înapoi când trage.
      // Modelele sunt puțin mai mari decât cercul de coliziune din simulare, ca să se vadă bine de sus.
      const scale = (u.radius / MODEL_RADIUS[model]) * VISUAL_SCALE;
      const bob = t.moving && model !== 'catapult' ? Math.abs(Math.sin(t.phase)) * (model === 'rider' ? 1.1 : 1.6) * scale : 0;
      const lunge = (u.attackFlash > 0 ? (isRangedKind(u.kind) ? (model === 'catapult' ? -2 : 0) : 2.5) : 0) * scale;
      this.p.set(wx(u.x) + Math.cos(t.heading) * lunge, bob, wz(u.y) + Math.sin(t.heading) * lunge);
      this.q.setFromAxisAngle(Y_AXIS, -t.heading);
      this.s.setScalar(scale);
      this.m.compose(this.p, this.q, this.s);
      const i = counts[model]++;
      if (i >= MAX_UNITS) continue;
      this.team[model].setMatrixAt(i, this.m);
      this.neutral[model].setMatrixAt(i, this.m);
      this.c.copy(this.civColors[u.owner]);
      if (u.attackFlash > 0) this.c.lerp(this.white, 0.55);
      this.team[model].setColorAt(i, this.c);

      if (u.kind === 'hero') {
        // Eroul: inel auriu pe sol și bara de viață mereu vizibilă, mai lată.
        if (rings < MAX_HEROES) {
          this.p.set(wx(u.x), 4, wz(u.y));
          this.s.setScalar(u.radius * 1.9);
          this.m.compose(this.p, IDENTITY, this.s);
          this.heroRings.setMatrixAt(rings++, this.m);
        }
        const barY = (BAR_HEIGHT[model] / VISUAL_SCALE) * scale + 4;
        if (bars < MAX_UNITS) this.addBar(bars++, wx(u.x), barY, wz(u.y), 22, 2.4, u.hp / u.maxHp, camera);
        const label = this.levelLabel(u.owner, this.sim.players[u.owner].heroLevel);
        label.position.set(wx(u.x), barY + 6, wz(u.y));
        label.visible = true;
      } else if (u.hp < u.maxHp && bars < MAX_UNITS) {
        this.addBar(bars++, wx(u.x), (BAR_HEIGHT[model] / VISUAL_SCALE) * scale, wz(u.y), model === 'catapult' || model === 'rider' ? 13 : 10, 1.6, u.hp / u.maxHp, camera);
      }
    }

    // Căderea unităților moarte: se răstoarnă pe spate, apoi intră în pământ.
    this.dying = this.dying.filter((d) => (d.t += dt) < 1.4);
    for (const d of this.dying) {
      const i = counts[d.model]++;
      if (i >= MAX_UNITS) continue;
      const fall = Math.min(1, d.t / 0.35);
      const sink = Math.max(0, d.t - 0.7) * 30 * d.scale;
      // Catapulta doar se înclină și se scufundă; restul se răstoarnă pe spate.
      const fallAngle = d.model === 'catapult' ? Math.PI / 10 : Math.PI / 2;
      this.e.set(0, -d.heading, fall * fallAngle, 'YZX');
      this.q.setFromEuler(this.e);
      this.p.set(wx(d.x), -sink, wz(d.y));
      this.s.setScalar(d.scale);
      this.m.compose(this.p, this.q, this.s);
      this.team[d.model].setMatrixAt(i, this.m);
      this.neutral[d.model].setMatrixAt(i, this.m);
      this.c.copy(this.civColors[d.owner]).multiplyScalar(0.6);
      this.team[d.model].setColorAt(i, this.c);
    }

    for (const k of MODELS) {
      const n = Math.min(counts[k], MAX_UNITS);
      for (const mesh of [this.team[k], this.neutral[k]]) {
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (this.team[k].instanceColor) this.team[k].instanceColor.needsUpdate = true;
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

  private initialHeading(u: Unit): number {
    const wp = u.path[u.waypoint];
    return wp ? Math.atan2(wp.y - u.y, wp.x - u.x) : 0;
  }

  /** O bară de viață întoarsă spre cameră, care scade de la dreapta la stânga. */
  private addBar(i: number, x: number, y: number, z: number, w: number, h: number, frac: number, camera: THREE.Camera): void {
    const f = Math.max(0, Math.min(1, frac));
    this.p.set(x, y, z);
    this.s.set(w + 1, h + 1, 1);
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
    for (const pr of this.sim.projectiles) {
      const tx = pr.target.x;
      const ty = pr.target.y;
      const done = Math.hypot(pr.x - pr.originX, pr.y - pr.originY);
      const left = Math.hypot(tx - pr.x, ty - pr.y);
      const total = done + left || 1;
      const t = done / total;
      const siege = pr.visual === 'stone' && pr.source === 'unit';
      // Înălțimea de unde pleacă: din vârful donjonului, de pe turn, sau din mâna / catapulta unității.
      const h0 = pr.source === 'castle' ? 120 : pr.source === 'tower' ? 66 : siege ? 9 : 8;
      const h1 = pr.target.isBuilding ? TARGET_HEIGHT[pr.target.type] : 6;
      const arc = total * (pr.source !== 'unit' ? 0.1 : siege ? 0.35 : 0.18);
      const y = h0 + (h1 - h0) * t + Math.sin(Math.PI * t) * arc;
      const heading = Math.atan2(ty - pr.y, tx - pr.x);
      const slope = (h1 - h0) / total + (Math.PI * arc * Math.cos(Math.PI * t)) / total;
      this.p.set(wx(pr.x), y, wz(pr.y));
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
        this.s.setScalar(1);
        this.m.compose(this.p, this.q, this.s);
        this.arrows.setMatrixAt(arrows++, this.m);
      }
    }
    this.arrows.count = arrows;
    this.stones.count = stones;
    this.arrows.instanceMatrix.needsUpdate = true;
    this.stones.instanceMatrix.needsUpdate = true;
  }

  /** Eticheta de nivel a eroului unui jucător (o refacem doar când se schimbă nivelul). */
  private levelLabel(owner: number, level: number): THREE.Sprite {
    let l = this.levelLabels.get(owner);
    if (l && l.level === level) return l.sprite;
    if (l) {
      l.sprite.material.map?.dispose();
      l.sprite.material.dispose();
      this.group.remove(l.sprite);
    }
    l = { sprite: makeLevelLabel(`Lv ${level}`), level };
    this.levelLabels.set(owner, l);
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

/** Un text mic, auriu, mereu cu fața spre cameră (nivelul eroului). */
function makeLevelLabel(text: string): THREE.Sprite {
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
  ctx.fillStyle = '#ffd54a';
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
