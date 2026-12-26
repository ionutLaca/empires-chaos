import * as THREE from 'three';
import { CAST_SECONDS, type Simulation, type SpellCast } from '../game/sim';
import type { Vec } from '../game/map';
import { wx, wz } from './coords';
import { merge } from './materials';

/** Câte piese de fiecare fel se pot vedea deodată (ce trece peste nu se mai desenează). */
const MAX_PIECES = 1500;

const LIGHTNING = 0xe6f2ff;
const HAIL = 0xe4f5ff;
const FROST = 0x4fb3ff;
const HEAL = 0x2fe06a;

/** De la ce înălțime cad fulgerul și grindina și la ce înălțime e capul unui soldat. */
const SKY = 130;
const HAIL_SKY = 65;
const HEAD = 15;

const HAIL_STONES = 24;
/** Cât durează căderea unei pietre de grindină (parte din efect); pietrele nu cad toate deodată. */
const HAIL_FALL = 0.35;
/** Fulgerul sare de la un inamic la altul la atâtea secunde (se vede încotro merge). */
const JUMP_DELAY = 0.07;
const BOLT_SECONDS = 0.3;
/** Fulgerul își schimbă forma de câteva ori cât se vede, ca să pâlpâie. */
const FLICKER = 0.08;

const X_AXIS = new THREE.Vector3(1, 0, 0);
const UPRIGHT = new THREE.Quaternion();

/** Un număr între 0 și 1 care pare la întâmplare, dar e mereu același pentru aceleași valori (piesele nu tremură de la un cadru la altul). */
function scatter(a: number, b: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Vrăjile preoților: fulgerul care cade din cer și sare de la un inamic la altul, grindina peste un grup
 * și semnele „+” verzi de deasupra celor vindecați. La fiecare cadru desenează vrăjile din `sim.casts`,
 * cu instancing (un singur apel de desenare pentru fiecare fel de piesă).
 */
export class SpellFx {
  readonly group = new THREE.Group();
  private readonly bolts: THREE.InstancedMesh;
  private readonly stones: THREE.InstancedMesh;
  private readonly crosses: THREE.InstancedMesh;
  private readonly rings: THREE.InstancedMesh;
  /** După final timpul jocului stă pe loc: îl continuăm noi, ca ultimele vrăji să se stingă, nu să rămână în aer. */
  private afterEnd = 0;

  // obiecte refolosite, ca să nu creăm gunoi la fiecare cadru
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  constructor(private readonly sim: Simulation) {
    const make = (geo: THREE.BufferGeometry, mat = new THREE.MeshBasicMaterial()) => {
      const mesh = new THREE.InstancedMesh(geo, mat, MAX_PIECES);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // inițializăm culorile per instanță
      mesh.setColorAt(0, this.c.setHex(0xffffff));
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    this.bolts = make(new THREE.BoxGeometry(1, 1, 1));
    this.stones = make(new THREE.IcosahedronGeometry(1, 0));
    this.crosses = make(merge([new THREE.BoxGeometry(3, 1, 0.6), new THREE.BoxGeometry(1, 3, 0.6)]));
    this.rings = make(
      new THREE.RingGeometry(0.84, 1, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.7, depthWrite: false }),
    );
    this.rings.renderOrder = 4;
  }

  /** dt = secundele de animație; camera întoarce semnele „+” cu fața spre jucător. */
  update(dt: number, camera: THREE.Camera): void {
    this.afterEnd = this.sim.isOver ? this.afterEnd + dt : 0;
    const now = this.sim.time + this.afterEnd;
    const meshes = [this.bolts, this.stones, this.crosses, this.rings];
    for (const mesh of meshes) mesh.count = 0;
    for (const cast of this.sim.casts) {
      const age = now - cast.time;
      // În multiplayer desenul e puțin în urma serverului: o vrajă primită deja poate fi încă „în viitor”.
      if (age >= 0 && age < CAST_SECONDS) this.draw(cast, age, camera.quaternion);
    }
    for (const mesh of meshes) {
      if (mesh.count === 0) continue;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }

  private draw(cast: SpellCast, age: number, toCamera: THREE.Quaternion): void {
    const spell = this.sim.players[cast.owner].civ.units.priest.spell;
    const [priest, ...hit] = cast.points;
    if (!spell || !priest || hit.length === 0) return;
    // Cât din efect a trecut (0..1) și sămânța formei, alta la fiecare vrajă.
    const k = age / CAST_SECONDS;
    const seed = cast.time * 7 + priest.x + priest.y * 3;
    // O scânteie deasupra preotului, ca să se vadă cine a făcut vraja.
    const color = spell.type === 'heal' ? HEAL : spell.type === 'chain' ? LIGHTNING : FROST;
    this.put(this.stones, this.at(this.p, priest, HEAD + 9), UPRIGHT, 2.4 * (1 - k), color);
    if (spell.type === 'chain') this.lightning(hit, age, seed);
    else if (spell.type === 'area') this.hail(hit[0], spell.radius, k, seed);
    else hit.forEach((ally, n) => this.healing(ally, k, seed + n, toCamera));
  }

  /** Fulgerul: din cer în primul inamic, apoi pe rând, peste capete, la fiecare dintre ceilalți. */
  private lightning(hit: Vec[], age: number, seed: number): void {
    hit.forEach((target, i) => {
      const t = age - i * JUMP_DELAY;
      if (t < 0 || t > BOLT_SECONDS) return;
      const fade = 1 - t / BOLT_SECONDS;
      const shape = seed + i * 17 + Math.floor(t / FLICKER) * 5;
      this.at(this.to, target, HEAD);
      if (i === 0) this.bolt(this.at(this.from, target, SKY), this.to, shape, 9, 1.6 * fade + 0.4, 0);
      else this.bolt(this.at(this.from, hit[i - 1], HEAD), this.to, shape, 5, 1.2 * fade + 0.3, 7);
      this.put(this.stones, this.to, UPRIGHT, 3.2 * fade, LIGHTNING);
    });
  }

  /** O linie frântă de lumină între două puncte, arcuită în sus cu `arc`. */
  private bolt(from: THREE.Vector3, to: THREE.Vector3, seed: number, segments: number, width: number, arc: number): void {
    const jag = from.distanceTo(to) * 0.09;
    this.a.copy(from);
    for (let i = 1; i <= segments; i++) {
      this.b.lerpVectors(from, to, i / segments);
      if (i < segments) {
        this.b.x += (scatter(seed, i) - 0.5) * 2 * jag;
        this.b.y += (scatter(seed + 1, i) - 0.5) * jag + Math.sin((Math.PI * i) / segments) * arc;
        this.b.z += (scatter(seed + 2, i) - 0.5) * 2 * jag;
      }
      const len = this.dir.subVectors(this.b, this.a).length();
      this.q.setFromUnitVectors(X_AXIS, this.dir.divideScalar(len || 1));
      this.p.addVectors(this.a, this.b).multiplyScalar(0.5);
      // Puțin mai lung decât trebuie, ca bucățile să se lipească la colțuri.
      this.s.set(len + width * 0.5, width, width);
      this.place(this.bolts, this.p, this.q, LIGHTNING);
      this.a.copy(this.b);
    }
  }

  /** Grindina: un inel cât zona lovită și pietre care cad pieziș în el, una după alta. */
  private hail(center: Vec, radius: number, k: number, seed: number): void {
    if (k < 0.85) this.put(this.rings, this.at(this.p, center, 1.4), UPRIGHT, radius * Math.min(1, 0.4 + k * 3), FROST);
    for (let i = 0; i < HAIL_STONES; i++) {
      const fall = (k - scatter(seed, i) * (1 - HAIL_FALL)) / HAIL_FALL;
      if (fall < 0 || fall > 1) continue;
      const angle = scatter(seed + 1, i) * Math.PI * 2;
      const r = Math.sqrt(scatter(seed + 2, i)) * radius;
      this.p.set(wx(center.x) + Math.cos(angle) * r - (1 - fall) * 14, (1 - fall) * HAIL_SKY + 1, wz(center.y) + Math.sin(angle) * r);
      const size = 1.3 + scatter(seed + 3, i) * 0.7;
      // Alungite, ca să se vadă că vin de sus cu viteză.
      this.s.set(size, size * 1.8, size);
      this.place(this.stones, this.p, UPRIGHT, HAIL);
    }
  }

  /** Vindecarea: un inel verde la picioarele aliatului și trei semne „+” care urcă deasupra lui, tot mai mici. */
  private healing(ally: Vec, k: number, seed: number, toCamera: THREE.Quaternion): void {
    if (k < 0.7) this.put(this.rings, this.at(this.p, ally, 1.4), UPRIGHT, 9 * Math.min(1, 0.4 + k * 3), HEAL);
    for (let i = 0; i < 3; i++) {
      const rise = k * 1.3 - i * 0.15;
      if (rise < 0 || rise > 1) continue;
      this.at(this.p, ally, HEAD + rise * 16);
      this.p.addScaledVector(this.dir.copy(X_AXIS).applyQuaternion(toCamera), (scatter(seed, i) - 0.5) * 12);
      this.put(this.crosses, this.p, toCamera, 1.8 * (1 - rise * 0.6), HEAL);
    }
  }

  /** Un punct de pe hartă, ridicat la înălțimea `y`. */
  private at(out: THREE.Vector3, v: Vec, y: number): THREE.Vector3 {
    return out.set(wx(v.x), y, wz(v.y));
  }

  private put(mesh: THREE.InstancedMesh, pos: THREE.Vector3, turn: THREE.Quaternion, size: number, color: number): void {
    this.s.setScalar(size);
    this.place(mesh, pos, turn, color);
  }

  /** Pune o piesă în cadrul acesta, cu mărimea din `this.s`. */
  private place(mesh: THREE.InstancedMesh, pos: THREE.Vector3, turn: THREE.Quaternion, color: number): void {
    if (mesh.count >= MAX_PIECES) return;
    mesh.setMatrixAt(mesh.count, this.m.compose(pos, turn, this.s));
    mesh.setColorAt(mesh.count++, this.c.setHex(color));
  }

  dispose(): void {
    for (const mesh of [this.bolts, this.stones, this.crosses, this.rings]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }
}
