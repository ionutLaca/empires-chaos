import * as THREE from 'three';
import { CASTLE_WRATH, LANE_WIDTH } from '../game/config';
import type { PlayerState } from '../game/sim';
import { wx, wz } from './coords';
import { merge, place } from './materials';
import { glowColor } from './effects';

/** Cât durează efectul abilitații castelului pe ecran (secunde reale). */
const DURATION = 1.6;

/**
 * Efectul „Castle Wrath”: zona abilității (cercul din jurul cetății și culoarele ei) se aprinde portocaliu
 * și se stinge, iar un inel de foc pornește din castel spre marginea cercului.
 */
export class WrathEffect {
  readonly group = new THREE.Group();
  private readonly zoneMat = new THREE.MeshBasicMaterial({
    color: 0xff7a2f,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  private readonly ringMat = this.zoneMat.clone();
  private readonly ring: THREE.Mesh;
  private age = DURATION;

  constructor(player: PlayerState) {
    const c = player.castle;
    this.group.position.set(wx(c.x), 0, wz(c.y));
    const parts: THREE.BufferGeometry[] = [place(new THREE.CircleGeometry(CASTLE_WRATH.radius, 64), 0, 0, 0, -Math.PI / 2)];
    for (const g of player.gates) {
      const strip = new THREE.PlaneGeometry(CASTLE_WRATH.laneReach, LANE_WIDTH + 20);
      strip.rotateX(-Math.PI / 2);
      strip.rotateY(-Math.atan2(g.dir.y, g.dir.x));
      strip.translate((g.dir.x * CASTLE_WRATH.laneReach) / 2, 0, (g.dir.y * CASTLE_WRATH.laneReach) / 2);
      parts.push(strip);
    }
    const zone = new THREE.Mesh(merge(parts), this.zoneMat);
    zone.position.y = 3;
    zone.renderOrder = 5;
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 64).rotateX(-Math.PI / 2), this.ringMat);
    this.ring.position.y = 5;
    this.ring.renderOrder = 6;
    this.group.add(zone, this.ring);
    this.group.visible = false;
  }

  play(): void {
    // Mai luminos decât alb cu efectele pornite, ca focul să strălucească (bloom).
    const c = glowColor(0xff7a2f);
    this.zoneMat.color.copy(c);
    this.ringMat.color.copy(c);
    this.age = 0;
    this.group.visible = true;
  }

  update(dt: number): void {
    if (this.age >= DURATION) return;
    this.age += dt;
    const k = Math.min(1, this.age / DURATION);
    this.zoneMat.opacity = 0.75 * (1 - k) * (1 - k);
    this.ringMat.opacity = 0.9 * (1 - k);
    const r = CASTLE_WRATH.radius * Math.min(1, this.age / (DURATION * 0.45));
    this.ring.scale.setScalar(Math.max(1, r));
    if (k >= 1) this.group.visible = false;
  }

  dispose(): void {
    this.zoneMat.dispose();
    this.ringMat.dispose();
  }
}
