import * as THREE from 'three';
import { BASE, CASTLE, LANE_WIDTH, TOWER } from '../game/config';
import { CENTER } from '../game/map';
import type { Building, PlayerState } from '../game/sim';
import { wx, wz } from './coords';
import { merge, paint, place } from './materials';
import { MonumentView } from './monument';

const STONE = 0xa39d92;
const STONE_LIGHT = 0xb4aea3;
const STONE_DARK = 0x7d776d;
const WOOD = 0x5b3d22;
const HP_COLORS = { good: 0x4cd137, mid: 0xfbc531, low: 0xe84118 };

/** Înălțimea zidului cetății (un om are cam 15). */
const WALL_H = 34;
const KEEP_H = 120;
const TOWER_H = 58;
/** Până unde ajunge vârful acoperișului (acolo lovesc vrăjile preoților). */
export const ROOF_TOP: Record<Building['type'], number> = { castle: KEEP_H + 34, tower: TOWER_H + 31 };

/**
 * Cetatea unui imperiu: castelul (donjonul), zidul cu porți și turnurile de apărare.
 * Piatra e comună tuturor; acoperișurile și steagurile sunt în culoarea civilizației.
 * Totul e construit direct în coordonatele lumii (grupul nu e rotit), ca porțile să cadă pe culoare.
 */
export class CastleView {
  readonly group = new THREE.Group();
  private readonly keep: BuildingView;
  private readonly towers: BuildingView[];
  /** Monumentul din spatele castelului, când imperiul o ia mult înaintea celorlalți. */
  private readonly monument: MonumentView;

  /** `mine`: cetatea jucătorului din acest browser (are raza de atac desenată); `tag` apare lângă nume. */
  constructor(player: PlayerState, mine: boolean, tag: string) {
    const c = player.castle;
    this.group.position.set(wx(c.x), 0, wz(c.y));
    const civColor = player.color;
    const stoneMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const roofMat = new THREE.MeshLambertMaterial({ color: civColor });

    // Zidul și porțile: nu se dărâmă (doar turnurile și castelul).
    const wall = new THREE.Mesh(buildWall(player), stoneMat);
    wall.castShadow = true;
    wall.receiveShadow = true;
    this.group.add(wall);

    // Castelul. Poarta lui privește spre centrul hărții (prima poartă spre centru).
    let front = player.gates[0].dir;
    for (const g of player.gates) if (toCenter(player, g.dir) > toCenter(player, front)) front = g.dir;
    const keepGroup = new THREE.Group();
    keepGroup.rotation.y = -Math.atan2(front.y, front.x);
    const keepParts = buildKeep(civColor, stoneMat, roofMat);
    keepGroup.add(...keepParts);
    this.keep = new BuildingView(c, keepGroup, KEEP_H + 40, 130, tag ? `${player.name} (${tag})` : player.name);
    this.group.add(this.keep.group);

    this.towers = player.towers.map((t) => {
      const g = new THREE.Group();
      g.add(...buildTower(stoneMat, roofMat));
      const view = new BuildingView(t, g, TOWER_H + 34, 44, null);
      view.group.position.set(t.x - c.x, 0, t.y - c.y);
      this.group.add(view.group);
      return view;
    });

    this.monument = new MonumentView(player, civColor);
    this.group.add(this.monument.group);

    // Raza de atac a castelului tău, desenată pe sol.
    if (mine) {
      const r = CASTLE.radius;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(CASTLE.range + r - 2, CASTLE.range + r + 2, 128).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthWrite: false }),
      );
      ring.position.y = 1;
      this.group.add(ring);
    }
  }

  update(dt: number): void {
    this.keep.update(dt);
    for (const t of this.towers) t.update(dt);
    this.monument.update(dt);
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

/** Cât de mult privește o direcție spre centrul hărții (poarta castelului e spre centru). */
function toCenter(player: PlayerState, dir: { x: number; y: number }): number {
  const c = player.castle;
  return dir.x * (CENTER.x - c.x) + dir.y * (CENTER.y - c.y);
}

/**
 * O clădire care se poate dărâma (castelul sau un turn): modelul, ruinele, bara de viață și (opțional) numele.
 */
class BuildingView {
  readonly group = new THREE.Group();
  private readonly rubble: THREE.Mesh;
  private readonly hpBg: THREE.Sprite;
  private readonly hpFill: THREE.Sprite;
  private readonly hpFillMat: THREE.SpriteMaterial;
  private readonly label: THREE.Sprite | null;
  private collapse = 0;

  constructor(
    private readonly b: Building,
    private readonly building: THREE.Group,
    private readonly height: number,
    private readonly barW: number,
    name: string | null,
  ) {
    this.group.add(building);
    const size = b.radius;
    const rubbleParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const d = ((i % 3) + 0.5) * size * 0.35;
      const s = size * (0.22 + (i % 4) * 0.07);
      rubbleParts.push(paint(place(new THREE.BoxGeometry(s, s * 0.6, s), Math.cos(a) * d, s * 0.3, Math.sin(a) * d, 0.3 * i, i, 0.2), i % 2 ? STONE_DARK : 0x5e5a52));
    }
    this.rubble = new THREE.Mesh(merge(rubbleParts), new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.rubble.castShadow = true;
    this.rubble.receiveShadow = true;
    this.rubble.visible = false;
    this.group.add(this.rubble);
    this.building.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });

    // Bara de viață și numele: sprite-uri, mereu cu fața spre cameră.
    const barH = name ? 9 : 5;
    this.hpBg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x1a1a1a, depthTest: false }));
    this.hpBg.scale.set(barW + 3, barH + 3, 1);
    this.hpFillMat = new THREE.SpriteMaterial({ color: HP_COLORS.good, depthTest: false });
    this.hpFill = new THREE.Sprite(this.hpFillMat);
    this.hpBg.position.set(0, height, 0);
    this.hpFill.position.set(0, height, 0);
    this.hpBg.renderOrder = 10;
    this.hpFill.renderOrder = 11;
    this.group.add(this.hpBg, this.hpFill);
    this.label = name ? makeLabel(name) : null;
    if (this.label) {
      // Destul de sus ca bara de viață să nu taie literele (se vede bine când camera e aproape).
      this.label.position.set(0, height + 34, 0);
      this.label.renderOrder = 10;
      this.group.add(this.label);
    }
    this.barH = barH;
  }

  private readonly barH: number;

  update(dt: number): void {
    const b = this.b;
    const frac = Math.max(0, b.hp / b.maxHp);
    if (b.alive) {
      // Turnurile neatinse nu-și arată bara, ca să nu încarce imaginea.
      const show = b.type === 'castle' || frac < 0.999;
      this.hpBg.visible = show;
      // Ancora sprite-ului e la marginea din stânga, ca bara să scadă spre stânga.
      this.hpFill.visible = show && frac > 0.005;
      this.hpFill.scale.set(this.barW * frac, this.barH, 1);
      this.hpFill.center.set(0.5 / Math.max(frac, 0.005), 0.5);
      this.hpFillMat.color.setHex(frac > 0.6 ? HP_COLORS.good : frac > 0.3 ? HP_COLORS.mid : HP_COLORS.low);
      return;
    }
    // Clădirea se prăbușește în pământ, apoi rămân doar ruinele.
    this.hpBg.visible = false;
    this.hpFill.visible = false;
    this.rubble.visible = true;
    if (this.collapse < 1) {
      this.collapse = Math.min(1, this.collapse + dt / 1.5);
      this.building.position.y = -this.height * 1.05 * this.collapse * this.collapse;
      this.building.rotation.z = 0.12 * this.collapse;
      this.building.visible = this.collapse < 1;
    }
    if (this.label) this.label.material.opacity = 0.55;
  }
}

/** Castelul: o sală pătrată cu patru turnulețe la colțuri și un donjon înalt în mijloc. Privește spre +X. */
function buildKeep(civColor: number, stoneMat: THREE.Material, roofMat: THREE.Material): THREE.Object3D[] {
  const r = CASTLE.radius;
  const hall = r * 1.5;
  const hallH = 40;
  const stoneParts: THREE.BufferGeometry[] = [
    paint(new THREE.BoxGeometry(hall, hallH, hall).translate(0, hallH / 2, 0), STONE),
    paint(new THREE.BoxGeometry(r * 0.95, KEEP_H, r * 0.95).translate(0, KEEP_H / 2, 0), STONE_LIGHT),
    // poarta castelului (spre +X)
    paint(new THREE.BoxGeometry(3, 20, 16).translate(hall / 2 + 0.5, 10, 0), WOOD),
    // ferestre înguste pe donjon
    ...[0.45, 0.7].flatMap((h) =>
      [0, 1, 2, 3].map((k) => {
        const a = (k * Math.PI) / 2;
        const d = r * 0.48;
        return paint(place(new THREE.BoxGeometry(1.2, 9, 3.5), Math.cos(a) * d, KEEP_H * h, Math.sin(a) * d, 0, -a, 0), 0x2b2620);
      }),
    ),
  ];
  const roofParts: THREE.BufferGeometry[] = [place(new THREE.ConeGeometry(r * 0.8, 34, 4), 0, KEEP_H + 17, 0, 0, Math.PI / 4)];
  for (const [sx, sz] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]) {
    const x = (sx * hall) / 2;
    const z = (sz * hall) / 2;
    stoneParts.push(paint(new THREE.CylinderGeometry(10, 11, 60, 10).translate(x, 30, z), STONE_DARK));
    roofParts.push(new THREE.ConeGeometry(13, 22, 10).translate(x, 71, z));
  }
  // creneluri pe sala de jos și pe donjon
  const crenel = (y: number, half: number, step: number, s: number) => {
    for (let i = -half; i <= half + 0.01; i += step) {
      for (const [ax, az] of [
        [i, half],
        [i, -half],
        [half, i],
        [-half, i],
      ]) {
        stoneParts.push(paint(new THREE.BoxGeometry(s, s, s).translate(ax, y + s / 2, az), STONE));
      }
    }
  };
  crenel(hallH, hall / 2 - 2, (hall - 4) / 8, 5);
  const stone = new THREE.Mesh(merge(stoneParts), stoneMat);
  const roof = new THREE.Mesh(merge(roofParts), roofMat);
  // steag pe donjon
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 26, 5).translate(0, KEEP_H + 44, 0), new THREE.MeshLambertMaterial({ color: WOOD }));
  const flag = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 12).translate(10, KEEP_H + 50, 0),
    new THREE.MeshLambertMaterial({ color: civColor, side: THREE.DoubleSide }),
  );
  return [stone, roof, pole, flag];
}

/** Un turn de apărare: rotund, cu creneluri și acoperiș în culoarea civilizației. */
function buildTower(stoneMat: THREE.Material, roofMat: THREE.Material): THREE.Object3D[] {
  const r = TOWER.radius;
  const parts: THREE.BufferGeometry[] = [
    paint(new THREE.CylinderGeometry(r * 0.85, r, TOWER_H, 12).translate(0, TOWER_H / 2, 0), STONE),
    // platforma de sus, puțin mai lată
    paint(new THREE.CylinderGeometry(r * 1.05, r * 0.9, 5, 12).translate(0, TOWER_H + 2.5, 0), STONE_DARK),
    // ușa și o fereastră îngustă
    paint(new THREE.BoxGeometry(2, 12, 6).translate(r * 0.95, 6, 0), WOOD),
  ];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    parts.push(paint(new THREE.BoxGeometry(3.5, 4.5, 3.5).translate(Math.cos(a) * r * 0.95, TOWER_H + 7, Math.sin(a) * r * 0.95), STONE));
  }
  const stone = new THREE.Mesh(merge(parts), stoneMat);
  const roof = new THREE.Mesh(
    merge([new THREE.CylinderGeometry(0.8, 0.8, 10, 5).translate(0, TOWER_H + 9, 0), new THREE.ConeGeometry(r * 0.95, 20, 12).translate(0, TOWER_H + 21, 0)]),
    roofMat,
  );
  return [stone, roof];
}

/** Zidul rotund al cetății, cu creneluri, cu câte o poartă (deschidere cu două turnulețe) pentru fiecare culoar. */
function buildWall(player: PlayerState): THREE.BufferGeometry {
  const R = BASE.wallRadius;
  const T = BASE.wallHalfThickness * 2;
  const gateHalfAngle = Math.asin(LANE_WIDTH / 2 / R);
  const gateAngles = player.gates.map((g) => Math.atan2(g.dir.y, g.dir.x));
  const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const inGate = (a: number) => gateAngles.some((g) => angleDiff(a, g) < gateHalfAngle);
  const parts: THREE.BufferGeometry[] = [];
  const N = 96;
  const segLen = ((2 * Math.PI * R) / N) * 1.04;
  for (let i = 0; i < N; i++) {
    const a = ((i + 0.5) / N) * Math.PI * 2;
    if (inGate(a)) continue;
    const x = Math.cos(a) * R;
    const z = Math.sin(a) * R;
    parts.push(paint(place(new THREE.BoxGeometry(segLen, WALL_H, T), x, WALL_H / 2, z, 0, -a + Math.PI / 2, 0), i % 7 === 0 ? STONE_DARK : STONE));
    // creneluri, din două în două segmente
    if (i % 2 === 0) {
      const ox = Math.cos(a) * (R + T * 0.3);
      const oz = Math.sin(a) * (R + T * 0.3);
      parts.push(paint(place(new THREE.BoxGeometry(segLen * 0.7, 5, T * 0.4), ox, WALL_H + 2.5, oz, 0, -a + Math.PI / 2, 0), STONE));
    }
  }
  // turnulețele de o parte și de alta a fiecărei porți
  for (const g of gateAngles) {
    for (const s of [-1, 1]) {
      const a = g + s * (gateHalfAngle + 0.02);
      const x = Math.cos(a) * R;
      const z = Math.sin(a) * R;
      parts.push(paint(new THREE.CylinderGeometry(9, 10, WALL_H + 14, 10).translate(x, (WALL_H + 14) / 2, z), STONE_DARK));
      for (let k = 0; k < 6; k++) {
        const b = (k / 6) * Math.PI * 2;
        parts.push(paint(new THREE.BoxGeometry(3, 4, 3).translate(x + Math.cos(b) * 8.5, WALL_H + 16, z + Math.sin(b) * 8.5), STONE));
      }
    }
  }
  return merge(parts);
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
  const h = 28;
  sprite.scale.set((h * w) / 96, h, 1);
  return sprite;
}
