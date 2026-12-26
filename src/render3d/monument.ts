import * as THREE from 'three';
import { BASE, MONUMENT } from '../game/config';
import { BACK_WALL, backOf } from '../game/map';
import type { PlayerState } from '../game/sim';
import { merge, paint } from './materials';

const STONE = 0xd8d1c2;
const STONE_DARK = 0xa39d92;
const GOLD = 0xe8b43a;
const OBELISK_H = 62;
const PLINTH_H = 15;
/** Secunde cât durează ridicarea (sau prăbușirea) monumentului. */
const RISE_TIME = 2;
/** Modelul e construit în unități mici și apoi mărit, ca să se vadă bine lângă castel. */
const SCALE = 1.25;
const PLINTH_W = 30;
/** Cât de departe de castel stă monumentul: în spatele lui, pe partea fără culoar, chiar dincolo de zid. */
const DISTANCE = BACK_WALL.radius + BASE.wallHalfThickness + (PLINTH_W * SCALE) / 2 + 2;

/**
 * „Victory Monument”: un obelisc pe un soclu în trepte, în spatele castelului unui imperiu care a luat-o mult înainte.
 * Benzile aurii de pe obelisc arată nivelul (1–3), iar eticheta de deasupra arată cât valorează în plus unitățile lui.
 * Se ridică din pământ când apare și se scufundă când imperiul nu mai e prea bun.
 * Grupul se pune în grupul cetății, deci pozițiile sunt față de castel.
 */
export class MonumentView {
  readonly group = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly bands: THREE.Mesh[] = [];
  private readonly glow: THREE.Mesh;
  private label: THREE.Sprite | null = null;
  private labelLevel = 0;
  /** 0 = în pământ, 1 = ridicat de tot. */
  private rise = 0;
  /** Nivelul arătat acum (rămâne cel vechi cât timp monumentul se scufundă). */
  private shown = 0;

  constructor(
    private readonly player: PlayerState,
    civColor: number,
  ) {
    const back = backOf(player.castle);
    this.group.position.set(back.x * DISTANCE, 0, back.y * DISTANCE);
    this.group.visible = false;

    const stoneMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const steps = [
      [PLINTH_W, 5, STONE_DARK],
      [23, 5, STONE],
      [16, 5, STONE_DARK],
    ] as const;
    let y = 0;
    const parts: THREE.BufferGeometry[] = [];
    for (const [w, h, color] of steps) {
      parts.push(paint(new THREE.BoxGeometry(w, h, w).translate(0, y + h / 2, 0), color));
      y += h;
    }
    // Obeliscul: patru fețe care se îngustează spre vârf, cu o piramidă aurie deasupra.
    parts.push(paint(new THREE.CylinderGeometry(3.6, 6.2, OBELISK_H, 4, 1).rotateY(Math.PI / 4).translate(0, PLINTH_H + OBELISK_H / 2, 0), STONE));
    parts.push(paint(new THREE.ConeGeometry(5.1, 9, 4).rotateY(Math.PI / 4).translate(0, PLINTH_H + OBELISK_H + 4.5, 0), GOLD));
    this.body.add(new THREE.Mesh(merge(parts), stoneMat));

    // Steagurile imperiului, pe două laturi ale soclului.
    const flagMat = new THREE.MeshLambertMaterial({ color: civColor, side: THREE.DoubleSide });
    for (const s of [-1, 1]) {
      const pole = new THREE.Mesh(paint(new THREE.CylinderGeometry(0.5, 0.5, 26, 5).translate(s * 13, 13 + 5, 0), 0x5b3d22), stoneMat);
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(8, 6).translate(s * 13 + s * 4, 27, 0), flagMat);
      this.body.add(pole, flag);
    }

    // Benzile aurii: câte una pentru fiecare nivel al monumentului.
    const bandMat = new THREE.MeshLambertMaterial({ color: GOLD, emissive: 0x4a3000 });
    for (let i = 0; i < MONUMENT.ratios.length; i++) {
      const h = PLINTH_H + 10 + i * 13;
      // Obeliscul se îngustează: banda e puțin mai lată decât el la înălțimea ei.
      const r = 6.2 - (2.6 * (h - PLINTH_H)) / OBELISK_H + 0.6;
      const band = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 2.4, 4).rotateY(Math.PI / 4).translate(0, h, 0), bandMat);
      band.visible = false;
      this.bands.push(band);
      this.body.add(band);
    }
    for (const m of this.body.children) m.castShadow = true;
    this.body.scale.setScalar(SCALE);
    this.group.add(this.body);

    // Un cerc auriu pe sol, ca să se vadă de departe.
    this.glow = new THREE.Mesh(
      new THREE.RingGeometry(24, 29, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    this.glow.position.y = 1.2;
    this.group.add(this.glow);
  }

  update(dt: number): void {
    const level = this.player.monument;
    if (level > 0) this.shown = level;
    this.rise = Math.max(0, Math.min(1, this.rise + (level > 0 ? dt : -dt) / RISE_TIME));
    this.group.visible = this.rise > 0;
    if (!this.group.visible) return;
    const total = (PLINTH_H + OBELISK_H + 9) * SCALE;
    this.body.position.y = -total * (1 - this.rise) * (1 - this.rise);
    this.bands.forEach((b, i) => (b.visible = i < this.shown));
    (this.glow.material as THREE.MeshBasicMaterial).opacity = 0.55 * this.rise;
    if (this.labelLevel !== this.shown) this.setLabel(this.shown);
    if (this.label) {
      this.label.position.y = total + 12 - total * (1 - this.rise);
      this.label.material.opacity = this.rise;
    }
  }

  private setLabel(level: number): void {
    if (this.label) {
      this.label.material.map?.dispose();
      this.label.material.dispose();
      this.group.remove(this.label);
    }
    this.labelLevel = level;
    this.label = makeLabel(`Bounty +${Math.round(MONUMENT.bountyPerLevel * level * 100)}%`);
    this.group.add(this.label);
  }
}

/** Eticheta aurie de deasupra monumentului. */
function makeLabel(text: string): THREE.Sprite {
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
  const h = 14;
  sprite.scale.set((h * w) / 80, h, 1);
  return sprite;
}
