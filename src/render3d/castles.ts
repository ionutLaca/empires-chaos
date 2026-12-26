import * as THREE from 'three';
import { BARRACKS, BASE, CASTLE, LANE_WIDTH, TOWER } from '../game/config';
import { CENTER, laneName } from '../game/map';
import type { Building, PlayerState } from '../game/sim';
import { ARCHITECTURE } from './architecture';
import { wx, wz } from './coords';
import { merge, paint, place } from './materials';
import { MonumentView } from './monument';

const HP_COLORS = { good: 0x4cd137, mid: 0xfbc531, low: 0xe84118 };
/** Cât ține prăbușirea unei clădiri, și ridicarea unei barăci reclădite (secunde). */
const COLLAPSE_TIME = 1.5;

/**
 * Cetatea unui imperiu: castelul, zidul cu porți, turnurile care le păzesc și barăcile dintre ele.
 * Fiecare imperiu are clădirile lui (architecture.ts); steagurile și acoperișurile sunt în culoarea jucătorului.
 */
export class CastleView {
  readonly group = new THREE.Group();
  private readonly buildings: BuildingView[];
  /** Monumentul din spatele castelului, când imperiul o ia mult înaintea celorlalți. */
  private readonly monument: MonumentView;

  /** `mine`: cetatea jucătorului din acest browser (are raza de atac și numele barăcilor); `tag` apare lângă nume. */
  constructor(player: PlayerState, mine: boolean, tag: string) {
    const c = player.castle;
    this.group.position.set(wx(c.x), 0, wz(c.y));
    const style = ARCHITECTURE[player.civ.id];
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });

    // Zidul și stâlpii porților: nu se dărâmă (doar turnurile, barăcile și castelul).
    const wall = new THREE.Mesh(buildWall(player), material);
    wall.castShadow = true;
    wall.receiveShadow = true;
    this.group.add(wall);

    /** O clădire cu fața spre `dir`; `scale` aduce modelul la raza din config.ts. */
    const add = (b: Building, parts: THREE.BufferGeometry[], dir: { x: number; y: number }, scale: number, look: BuildingLook): BuildingView => {
      const geo = merge(parts).scale(scale, scale, scale).rotateY(-Math.atan2(dir.y, dir.x));
      const view = new BuildingView(b, new THREE.Mesh(geo, material), style.rubble, look);
      view.group.position.set(b.x - c.x, 0, b.y - c.y);
      this.group.add(view.group);
      return view;
    };

    // Castelul privește spre centrul hărții (prima poartă spre centru).
    let front = player.gates[0].dir;
    for (const g of player.gates) if (toCenter(player, g.dir) > toCenter(player, front)) front = g.dir;
    this.buildings = [
      add(c, style.castle(player.color), front, CASTLE.radius / 50, { barW: 130, name: tag ? `${player.name} (${tag})` : player.name, nameH: 28 }),
      // Turnurile stau câte două la fiecare poartă și privesc, ca ea, spre culoar.
      ...player.towers.map((t, i) => add(t, style.tower(player.color), player.gates[Math.floor(i / 2)].dir, TOWER.radius / 15, { barW: 44 })),
      ...player.barracks.map((b, i) =>
        add(b, style.barracks(player.color), player.gates[i].dir, BARRACKS.radius / 26, {
          barW: 56,
          // Barăcile tale au numele din panou; pe ruine scrie ce poți face cu ele.
          ...(mine ? { name: laneName(player.slot, b.lane), nameH: 22, ruinsName: 'Rebuild' } : {}),
        }),
      ),
    ];

    this.monument = new MonumentView(player, player.color);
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
    for (const b of this.buildings) b.update(dt);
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

/** Ce se vede deasupra unei clădiri. */
interface BuildingLook {
  /** Lățimea barei de viață. */
  barW: number;
  /** Numele de deasupra ei și înălțimea literelor (fără nume, doar bara de viață, după ce e lovită). */
  name?: string;
  nameH?: number;
  /** Ce scrie pe ruine, în locul numelui. */
  ruinsName?: string;
}

/**
 * O clădire care se poate dărâma (castelul, un turn sau o baracă): modelul, ruinele, bara de viață și (opțional) numele.
 * O baracă reclădită se ridică la loc din ruine.
 */
class BuildingView {
  readonly group = new THREE.Group();
  private readonly height: number;
  private readonly barH: number;
  private readonly rubble: THREE.Mesh;
  private readonly hpBg: THREE.Sprite;
  private readonly hpFill: THREE.Sprite;
  private readonly hpFillMat: THREE.SpriteMaterial;
  private readonly label: THREE.Sprite | null;
  private readonly ruinsLabel: THREE.Sprite | null;
  /** 0 = în picioare, 1 = dărâmată de tot. */
  private collapse: number;

  constructor(
    private readonly b: Building,
    private readonly model: THREE.Mesh,
    rubbleColors: [number, number],
    private readonly look: BuildingLook,
  ) {
    model.castShadow = true;
    model.receiveShadow = true;
    this.group.add(model);
    model.geometry.computeBoundingBox();
    this.height = model.geometry.boundingBox!.max.y;
    // Cine intră într-un meci început vede direct ruinele.
    this.collapse = b.alive ? 0 : 1;

    this.rubble = new THREE.Mesh(buildRubble(b.radius, rubbleColors), new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.rubble.castShadow = true;
    this.rubble.receiveShadow = true;
    this.group.add(this.rubble);

    // Bara de viață și numele: sprite-uri, mereu cu fața spre cameră.
    this.barH = b.type === 'castle' ? 9 : 5;
    const barY = this.height + (b.type === 'castle' ? 16 : 8);
    this.hpBg = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x1a1a1a, depthTest: false }));
    this.hpBg.scale.set(look.barW + 3, this.barH + 3, 1);
    this.hpFillMat = new THREE.SpriteMaterial({ color: HP_COLORS.good, depthTest: false });
    this.hpFill = new THREE.Sprite(this.hpFillMat);
    this.hpBg.position.set(0, barY, 0);
    this.hpFill.position.set(0, barY, 0);
    this.hpBg.renderOrder = 10;
    this.hpFill.renderOrder = 11;
    this.group.add(this.hpBg, this.hpFill);
    // Destul de sus ca bara de viață să nu taie literele (se vede bine când camera e aproape).
    const label = (text: string | undefined, y: number): THREE.Sprite | null => {
      if (!text) return null;
      const sprite = makeLabel(text, look.nameH ?? 22);
      sprite.position.set(0, y, 0);
      sprite.renderOrder = 10;
      this.group.add(sprite);
      return sprite;
    };
    this.label = label(look.name, barY + this.barH + (look.nameH ?? 0) * 0.85);
    this.ruinsLabel = label(look.ruinsName, 34);
    this.update(0);
  }

  update(dt: number): void {
    const { b, look } = this;
    this.collapse = THREE.MathUtils.clamp(this.collapse + (b.alive ? -dt : dt) / COLLAPSE_TIME, 0, 1);
    // Clădirea se prăbușește în pământ, apoi rămân doar ruinele; reclădită, iese la loc din ele.
    const down = this.collapse ** 2;
    this.model.visible = this.collapse < 1;
    this.model.position.y = -this.height * 1.05 * down;
    this.model.rotation.z = b.alive ? 0 : 0.12 * this.collapse;
    this.rubble.visible = this.collapse > 0;

    const frac = Math.max(0, b.hp / b.maxHp);
    // Turnurile și barăcile neatinse nu-și arată bara, ca să nu încarce imaginea.
    const show = b.alive && (b.type === 'castle' || frac < 0.999);
    this.hpBg.visible = show;
    // Ancora sprite-ului e la marginea din stânga, ca bara să scadă spre stânga.
    this.hpFill.visible = show && frac > 0.005;
    this.hpFill.scale.set(look.barW * frac, this.barH, 1);
    this.hpFill.center.set(0.5 / Math.max(frac, 0.005), 0.5);
    this.hpFillMat.color.setHex(frac > 0.6 ? HP_COLORS.good : frac > 0.3 ? HP_COLORS.mid : HP_COLORS.low);
    if (this.ruinsLabel) this.ruinsLabel.visible = !b.alive;
    if (!this.label) return;
    this.label.visible = b.alive || !this.ruinsLabel;
    this.label.material.opacity = b.alive ? 1 : 0.55;
  }
}

/** Ruinele: bolovani și grinzi, în culorile clădirii. */
function buildRubble(size: number, [a, b]: [number, number]): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    const d = ((i % 3) + 0.5) * size * 0.35;
    const s = size * (0.22 + (i % 4) * 0.07);
    parts.push(paint(place(new THREE.BoxGeometry(s, s * 0.6, s), Math.cos(angle) * d, s * 0.3, Math.sin(angle) * d, 0.3 * i, i, 0.2), i % 2 ? a : b));
  }
  return merge(parts);
}

/** Zidul rotund al cetății, cu câte o poartă (deschidere între doi stâlpi) pentru fiecare culoar. */
function buildWall(player: PlayerState): THREE.BufferGeometry {
  const style = ARCHITECTURE[player.civ.id];
  const R = BASE.wallRadius;
  const gateHalfAngle = Math.asin(LANE_WIDTH / 2 / R);
  const gateAngles = player.gates.map((g) => Math.atan2(g.dir.y, g.dir.x));
  const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  /** Pune piesele pe cerc, la unghiul `a`, cu fața în afară. */
  const onRing = (parts: THREE.BufferGeometry[], a: number) => parts.map((p) => place(p, Math.cos(a) * R, 0, Math.sin(a) * R, 0, -a));
  const N = 96;
  const segLen = ((2 * Math.PI * R) / N) * 1.04;
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < N; i++) {
    const a = ((i + 0.5) / N) * Math.PI * 2;
    if (!gateAngles.some((g) => angleDiff(a, g) < gateHalfAngle)) parts.push(...onRing(style.wall(segLen, i), a));
  }
  for (const g of gateAngles) for (const s of [-1, 1]) parts.push(...onRing(style.gatePost(player.color), g + s * (gateHalfAngle + 0.02)));
  return merge(parts);
}

/** Un text desenat pe un canvas și pus pe un sprite cu înălțimea `h`. */
function makeLabel(text: string, h: number): THREE.Sprite {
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
  sprite.scale.set((h * w) / 96, h, 1);
  return sprite;
}
