import * as THREE from 'three';
import { CASTLE } from '../game/config';
import { CENTER } from '../game/map';
import type { PlayerState } from '../game/sim';
import { wx, wz } from './coords';
import { merge, paint, place } from './materials';

const STONE = 0xa39d92;
const STONE_DARK = 0x7d776d;
const WOOD = 0x5b3d22;
const HP_COLORS = { good: 0x4cd137, mid: 0xfbc531, low: 0xe84118 };

const HP_BAR_W = 90;
const HP_BAR_H = 8;
const HP_BAR_Y = 92;

/** Un castel: piatră (comună tuturor) + acoperișuri și steaguri în culoarea civilizației. */
export class CastleView {
  readonly group = new THREE.Group();
  private readonly building = new THREE.Group();
  private readonly rubble: THREE.Mesh;
  private readonly hpBg: THREE.Sprite;
  private readonly hpFill: THREE.Sprite;
  private readonly label: THREE.Sprite;
  private readonly hpFillMat: THREE.SpriteMaterial;
  private collapse = 0;

  constructor(private readonly player: PlayerState) {
    const c = player.castle;
    this.group.position.set(wx(c.x), 0, wz(c.y));
    // Poarta castelului privește spre centrul hărții.
    this.group.rotation.y = -Math.atan2(CENTER.y - c.y, CENTER.x - c.x);

    const civColor = player.civ.color;
    const stone = new THREE.MeshLambertMaterial({ vertexColors: true });
    const roof = new THREE.MeshLambertMaterial({ color: civColor });

    const r = CASTLE.radius;
    const stoneParts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(r * 1.7, 26, r * 1.7).translate(0, 13, 0), STONE),
      paint(new THREE.BoxGeometry(r * 1.05, 48, r * 1.05).translate(0, 24, 0), STONE),
      // poarta (spre +X, adică spre centrul hărții)
      paint(new THREE.BoxGeometry(4, 16, 14).translate(r * 0.86, 8, 0), WOOD),
    ];
    const roofParts: THREE.BufferGeometry[] = [place(new THREE.ConeGeometry(r * 0.85, 26, 4), 0, 61, 0, 0, Math.PI / 4)];
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const x = sx * r * 0.85;
      const z = sz * r * 0.85;
      stoneParts.push(paint(new THREE.CylinderGeometry(10, 11, 42, 10).translate(x, 21, z), STONE_DARK));
      roofParts.push(new THREE.ConeGeometry(13, 20, 10).translate(x, 52, z));
    }
    // creneluri pe zidul de jos
    for (let i = -2; i <= 2; i++) {
      for (const [ax, az] of [
        [i * 12, r * 0.85],
        [i * 12, -r * 0.85],
        [r * 0.85, i * 12],
        [-r * 0.85, i * 12],
      ]) {
        stoneParts.push(paint(new THREE.BoxGeometry(5, 5, 5).translate(ax, 28.5, az), STONE));
      }
    }
    const stoneMesh = new THREE.Mesh(merge(stoneParts), stone);
    const roofMesh = new THREE.Mesh(merge(roofParts), roof);
    // steag pe turnul principal
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 22, 5).translate(0, 85, 0), new THREE.MeshLambertMaterial({ color: WOOD }));
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 10).translate(8, 90, 0),
      new THREE.MeshLambertMaterial({ color: civColor, side: THREE.DoubleSide }),
    );
    for (const m of [stoneMesh, roofMesh, pole, flag]) {
      m.castShadow = true;
      m.receiveShadow = true;
      this.building.add(m);
    }
    this.group.add(this.building);

    // Ruinele apar când castelul cade.
    const rubbleParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const d = (i % 3) * 12 + 6;
      const s = 8 + (i % 4) * 3;
      rubbleParts.push(paint(place(new THREE.BoxGeometry(s, s * 0.6, s), Math.cos(a) * d, s * 0.3, Math.sin(a) * d, 0.3 * i, i, 0.2), i % 2 ? STONE_DARK : 0x5e5a52));
    }
    this.rubble = new THREE.Mesh(merge(rubbleParts), new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.rubble.castShadow = true;
    this.rubble.receiveShadow = true;
    this.rubble.visible = false;
    this.group.add(this.rubble);

    // Raza de atac a castelului tău, desenată pe sol.
    if (player.isHuman) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(CASTLE.range + r - 1.5, CASTLE.range + r + 1.5, 96).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false }),
      );
      ring.position.y = 1;
      this.group.add(ring);
    }

    // Bara de viață și numele: sprite-uri, mereu cu fața spre cameră.
    this.hpBg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x1a1a1a, depthTest: false }));
    this.hpBg.scale.set(HP_BAR_W + 3, HP_BAR_H + 3, 1);
    this.hpFillMat = new THREE.SpriteMaterial({ color: HP_COLORS.good, depthTest: false });
    this.hpFill = new THREE.Sprite(this.hpFillMat);
    this.label = makeLabel(player.isHuman ? `${player.civ.name} (You)` : player.civ.name);
    for (const s of [this.hpBg, this.hpFill, this.label]) {
      // Sprite-urile nu se rotesc odată cu castelul: le punem în scenă relativ la grup, dar fără rotație.
      s.renderOrder = 10;
    }
    this.hpBg.position.set(0, HP_BAR_Y, 0);
    this.hpFill.position.set(0, HP_BAR_Y, 0);
    this.label.position.set(0, HP_BAR_Y + 17, 0);
    this.group.add(this.hpBg, this.hpFill, this.label);
  }

  update(dt: number): void {
    const c = this.player.castle;
    const frac = Math.max(0, c.hp / c.maxHp);
    if (c.alive) {
      // Ancora sprite-ului e la marginea din stânga, ca bara să scadă spre stânga.
      this.hpFill.visible = frac > 0.005;
      this.hpFill.scale.set(HP_BAR_W * frac, HP_BAR_H, 1);
      this.hpFill.center.set(0.5 / Math.max(frac, 0.005), 0.5);
      this.hpFillMat.color.setHex(frac > 0.6 ? HP_COLORS.good : frac > 0.3 ? HP_COLORS.mid : HP_COLORS.low);
      return;
    }
    // Castelul se prăbușește în pământ, apoi rămân doar ruinele.
    this.hpBg.visible = false;
    this.hpFill.visible = false;
    this.rubble.visible = true;
    if (this.collapse < 1) {
      this.collapse = Math.min(1, this.collapse + dt / 1.5);
      this.building.position.y = -95 * this.collapse * this.collapse;
      this.building.rotation.z = 0.12 * this.collapse;
      this.building.visible = this.collapse < 1;
    }
    this.label.material.opacity = 0.55;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          (m as THREE.Material & { map?: THREE.Texture | null }).map?.dispose();
          m.dispose();
        }
      }
    });
  }
}

/** Un text desenat pe un canvas și pus pe un sprite. */
function makeLabel(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const fontSize = 64;
  ctx.font = `bold ${fontSize}px system-ui, sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 40;
  canvas.width = w;
  canvas.height = 96;
  ctx.font = `bold ${fontSize}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 12;
  ctx.strokeStyle = '#000';
  ctx.strokeText(text, w / 2, 48);
  ctx.fillStyle = '#fff';
  ctx.fillText(text, w / 2, 48);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  const h = 20;
  sprite.scale.set((h * w) / 96, h, 1);
  return sprite;
}
