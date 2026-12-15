import * as THREE from 'three';
import type { UnitKind } from '../game/civs';
import type { Simulation, Unit } from '../game/sim';
import { wx, wz } from './coords';
import { merge, paint, place } from './materials';

const MAX_UNITS = 2500;
const VISUAL_SCALE = 1.3;
const MAX_PROJECTILES = 1500;
const SKIN = 0xe2b48a;
const STEEL = 0xb8bcc4;
const LEATHER = 0x6b4a2b;
const DARK = 0x2b2b2b;

/**
 * Modelele unităților, construite din forme simple. Fiecare tip are două părți:
 * „team” (colorată în culoarea civilizației, per unitate) și „neutral” (cap, armă, cu culorile lor).
 * Modelul privește spre +X.
 */
function unitGeometries(kind: UnitKind): { team: THREE.BufferGeometry; neutral: THREE.BufferGeometry } {
  if (kind === 'melee') {
    return {
      team: merge([
        new THREE.CylinderGeometry(4.2, 5.2, 10, 8).translate(0, 8, 0),
        // scut pe partea stângă (-Z)
        place(new THREE.BoxGeometry(1.4, 9, 7), 3.5, 8.5, -5),
        // creasta coifului
        new THREE.BoxGeometry(5, 1.6, 1.2).translate(-0.5, 20.6, 0),
      ]),
      neutral: merge([
        paint(new THREE.SphereGeometry(3.1, 10, 8).translate(0, 16, 0), SKIN),
        paint(new THREE.SphereGeometry(3.4, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 16.6, 0), STEEL),
        // sabia în mâna dreaptă (+Z), îndreptată înainte
        paint(new THREE.BoxGeometry(11, 1, 1.4).translate(7, 9, 5), STEEL),
        paint(new THREE.BoxGeometry(1.4, 1.4, 3.5).translate(2, 9, 5), LEATHER),
        // picioare
        paint(new THREE.BoxGeometry(3, 3, 2.2).translate(0.5, 1.5, -2.2), DARK),
        paint(new THREE.BoxGeometry(3, 3, 2.2).translate(0.5, 1.5, 2.2), DARK),
      ]),
    };
  }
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
}

interface Tracked {
  x: number;
  y: number;
  heading: number;
  moving: boolean;
  phase: number;
}

interface Dying {
  kind: UnitKind;
  owner: number;
  x: number;
  y: number;
  heading: number;
  t: number;
}

/** Desenează toate unitățile, barele lor de viață și proiectilele, cu instancing (un singur apel per tip). */
export class UnitsView {
  readonly group = new THREE.Group();
  private readonly team: Record<UnitKind, THREE.InstancedMesh>;
  private readonly neutral: Record<UnitKind, THREE.InstancedMesh>;
  private readonly hpBg: THREE.InstancedMesh;
  private readonly hpFill: THREE.InstancedMesh;
  private readonly arrows: THREE.InstancedMesh;
  private readonly stones: THREE.InstancedMesh;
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
    this.civColors = sim.players.map((p) => new THREE.Color(p.civ.color));
    const make = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number, shadows = true) => {
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = shadows;
      this.group.add(mesh);
      return mesh;
    };
    const melee = unitGeometries('melee');
    const ranged = unitGeometries('ranged');
    const teamMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const neutralMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.team = { melee: make(melee.team, teamMat, MAX_UNITS), ranged: make(ranged.team, teamMat, MAX_UNITS) };
    this.neutral = { melee: make(melee.neutral, neutralMat, MAX_UNITS), ranged: make(ranged.neutral, neutralMat, MAX_UNITS) };
    // inițializăm culorile per instanță
    for (const k of ['melee', 'ranged'] as UnitKind[]) this.team[k].setColorAt(0, this.white);

    const bar = new THREE.PlaneGeometry(1, 1);
    this.hpBg = make(bar, new THREE.MeshBasicMaterial({ color: 0x151515, depthWrite: false }), MAX_UNITS, false);
    this.hpFill = make(bar.clone(), new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false }), MAX_UNITS, false);
    this.hpFill.setColorAt(0, this.white);
    this.hpBg.renderOrder = 5;
    this.hpFill.renderOrder = 6;

    this.arrows = make(
      new THREE.CylinderGeometry(0.45, 0.45, 10, 4).rotateZ(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xf2ead6 }),
      MAX_PROJECTILES,
      false,
    );
    this.stones = make(new THREE.DodecahedronGeometry(3.2, 0), new THREE.MeshLambertMaterial({ color: 0x5a554c }), MAX_PROJECTILES);
  }

  /** dt = timpul de joc scurs (secunde), pentru animații; camera e folosită pentru barele de viață. */
  update(dt: number, camera: THREE.Camera): void {
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    const counts = { melee: 0, ranged: 0 };
    let bars = 0;

    // Unitățile care au dispărut din simulare de la cadrul trecut au murit: le animăm căderea.
    const present = new Set<number>();
    for (const u of this.sim.units) present.add(u.id);
    for (const [id, u] of this.lastSeen) {
      if (!present.has(id)) {
        const t = this.tracked.get(id);
        this.dying.push({ kind: u.kind, owner: u.owner, x: u.x, y: u.y, heading: t?.heading ?? 0, t: 0 });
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
      if (t.moving) t.phase += dt * u.stats.speed * 0.25;

      const bob = t.moving ? Math.abs(Math.sin(t.phase)) * 1.6 : 0;
      const lunge = u.attackFlash > 0 && u.kind === 'melee' ? 2.5 : 0;
      this.p.set(wx(u.x) + Math.cos(t.heading) * lunge, bob, wz(u.y) + Math.sin(t.heading) * lunge);
      this.q.setFromAxisAngle(Y_AXIS, -t.heading);
      // Modelele sunt puțin mai mari decât cercul de coliziune din simulare, ca să se vadă bine de sus.
      this.s.setScalar((u.radius / (u.kind === 'melee' ? 7 : 6)) * VISUAL_SCALE);
      this.m.compose(this.p, this.q, this.s);
      const i = counts[u.kind]++;
      if (i >= MAX_UNITS) continue;
      this.team[u.kind].setMatrixAt(i, this.m);
      this.neutral[u.kind].setMatrixAt(i, this.m);
      this.c.copy(this.civColors[u.owner]);
      if (u.attackFlash > 0) this.c.lerp(this.white, 0.55);
      this.team[u.kind].setColorAt(i, this.c);

      if (u.hp < u.maxHp && bars < MAX_UNITS) {
        this.addBar(bars++, wx(u.x), 33, wz(u.y), 16, 2.2, u.hp / u.maxHp, camera);
      }
    }

    // Căderea unităților moarte: se răstoarnă pe spate, apoi intră în pământ.
    this.dying = this.dying.filter((d) => (d.t += dt) < 1.4);
    for (const d of this.dying) {
      const i = counts[d.kind]++;
      if (i >= MAX_UNITS) continue;
      const fall = Math.min(1, d.t / 0.35);
      const sink = Math.max(0, d.t - 0.7) * 30;
      this.e.set(0, -d.heading, (fall * Math.PI) / 2, 'YZX');
      this.q.setFromEuler(this.e);
      this.p.set(wx(d.x), -sink, wz(d.y));
      this.s.setScalar(VISUAL_SCALE);
      this.m.compose(this.p, this.q, this.s);
      this.team[d.kind].setMatrixAt(i, this.m);
      this.neutral[d.kind].setMatrixAt(i, this.m);
      this.c.copy(this.civColors[d.owner]).multiplyScalar(0.6);
      this.team[d.kind].setColorAt(i, this.c);
    }

    for (const k of ['melee', 'ranged'] as UnitKind[]) {
      const n = Math.min(counts[k], MAX_UNITS);
      for (const mesh of [this.team[k], this.neutral[k]]) {
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (this.team[k].instanceColor) this.team[k].instanceColor.needsUpdate = true;
    }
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
      const h0 = pr.fromCastle ? 62 : 11;
      const h1 = pr.target.isCastle ? 30 : 10;
      const arc = total * (pr.fromCastle ? 0.12 : 0.18);
      const y = h0 + (h1 - h0) * t + Math.sin(Math.PI * t) * arc;
      const heading = Math.atan2(ty - pr.y, tx - pr.x);
      const slope = (h1 - h0) / total + (Math.PI * arc * Math.cos(Math.PI * t)) / total;
      this.p.set(wx(pr.x), y, wz(pr.y));
      if (pr.fromCastle) {
        if (stones >= MAX_PROJECTILES) continue;
        this.q.identity();
        this.s.setScalar(1);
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

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
  }
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
