import * as THREE from 'three';
import type { HeroAbility } from '../game/heroes';
import { wx, wz } from './coords';
import { glowColor } from './effects';

/** Cât durează pe ecran efectul unei abilități de erou (secunde reale). */
const DURATION = 0.9;

interface Active {
  mesh: THREE.Mesh;
  disc: THREE.Mesh;
  radius: number;
  age: number;
}

/**
 * Efectele abilităților eroilor: un disc colorat care se stinge și un inel care pornește
 * din centru spre marginea zonei abilității.
 */
export class HeroFx {
  readonly group = new THREE.Group();
  private readonly ringGeo = new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2);
  private readonly discGeo = new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2);
  private active: Active[] = [];

  play(ability: HeroAbility, x: number, y: number): void {
    const mat = () =>
      new THREE.MeshBasicMaterial({ color: glowColor(ability.color), transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(this.ringGeo, mat());
    const disc = new THREE.Mesh(this.discGeo, mat());
    for (const m of [mesh, disc]) {
      m.position.set(wx(x), m === mesh ? 5 : 3, wz(y));
      m.renderOrder = 6;
      this.group.add(m);
    }
    this.active.push({ mesh, disc, radius: Math.max(25, ability.radius), age: 0 });
  }

  update(dt: number): void {
    for (const a of this.active) {
      a.age += dt;
      const k = Math.min(1, a.age / DURATION);
      a.mesh.scale.setScalar(a.radius * Math.min(1, 0.2 + k * 1.6));
      a.disc.scale.setScalar(a.radius);
      (a.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
      (a.disc.material as THREE.MeshBasicMaterial).opacity = 0.45 * (1 - k) * (1 - k);
      if (k >= 1) this.remove(a);
    }
    this.active = this.active.filter((a) => a.age < DURATION);
  }

  private remove(a: Active): void {
    for (const m of [a.mesh, a.disc]) {
      this.group.remove(m);
      (m.material as THREE.Material).dispose();
    }
  }

  dispose(): void {
    for (const a of this.active) this.remove(a);
    this.active = [];
    this.ringGeo.dispose();
    this.discGeo.dispose();
  }
}
