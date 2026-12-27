import * as THREE from 'three';
import { BARRACKS, CASTLE, TOWER } from '../game/config';
import { BACK_WALL, backOf, CENTER, laneName } from '../game/map';
import type { Barracks, Building, PlayerState } from '../game/sim';
import { ARCHITECTURE } from './architecture';
import { wx, wz } from './coords';
import { merge, paint, place } from './materials';
import { MonumentView } from './monument';

const HP_COLORS = { good: 0x4cd137, mid: 0xfbc531, low: 0xe84118 };
/** Bara unei barăci care se reclădește: cât e gata din ea (la fel în panou: --rebuild din style.css). */
const REBUILD_COLOR = 0x74b9ff;
/** Cât ține prăbușirea unei clădiri (secunde). */
const COLLAPSE_TIME = 1.5;

/**
 * Cetatea unui imperiu: castelul, pe fiecare culoar două turnuri și baraca dintre ele, iar în spate zidul.
 * Fiecare imperiu are clădirile lui (architecture.ts); steagurile și acoperișurile sunt în culoarea jucătorului.
 */
export class CastleView {
  readonly group = new THREE.Group();
  private readonly buildings: BuildingView[];
  /** Monumentul din spatele castelului, când imperiul o ia mult înaintea celorlalți. */
  private readonly monument: MonumentView;

  /** `mine`: cetatea jucătorului din acest browser (are raza de atac și numele barăcilor); `tag` apare lângă nume. */
  constructor(
    private readonly player: PlayerState,
    mine: boolean,
    tag: string,
  ) {
    const c = player.castle;
    this.group.position.set(wx(c.x), 0, wz(c.y));
    const style = ARCHITECTURE[player.civ.id];
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });

    // Zidul nu se dărâmă (doar turnurile, barăcile și castelul).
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
          ...(mine ? { name: laneName(player.slot, b.lane), nameH: 22, ruinsName: 'Rebuild', siteName: 'Rebuilding' } : {}),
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

  /** `time`: timpul jocului (pentru barăcile care se reclădesc). */
  update(dt: number, time: number): void {
    for (const view of this.buildings) {
      const { b } = view;
      const at = b.type === 'barracks' ? (b as Barracks).rebuiltAt : null;
      view.update(dt, this.player.castle.alive, at === null ? null : THREE.MathUtils.clamp(1 - (at - time) / BARRACKS.rebuildTime, 0, 1));
    }
    this.monument.update(dt);
  }

  /** Până unde ajunge vârful acoperișului unei clădiri de aici (acolo lovesc vrăjile preoților). */
  roofOf(b: Building): number {
    return this.buildings.find((view) => view.b === b)!.height;
  }

  dispose(): void {
    for (const view of this.buildings) view.dispose();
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
  /** Ce scrie pe ruine, în locul numelui (cât timp castelul e în picioare, deci se mai poate face ceva cu ele). */
  ruinsName?: string;
  /** Și ce scrie cât se reclădește. */
  siteName?: string;
}

/**
 * O clădire care se poate dărâma (castelul, un turn sau o baracă): modelul, ruinele, bara de viață și (opțional) numele.
 * O baracă reclădită crește la loc din ruine, între schele (BuildingSite).
 */
class BuildingView {
  readonly group = new THREE.Group();
  /** Până unde ajunge vârful acoperișului. */
  readonly height: number;
  private readonly barH: number;
  private readonly rubble: THREE.Mesh;
  private readonly hpBg: THREE.Sprite;
  private readonly hpFill: THREE.Sprite;
  private readonly hpFillMat: THREE.SpriteMaterial;
  private readonly label: THREE.Sprite | null;
  private readonly ruinsLabel: THREE.Sprite | null;
  private readonly siteLabel: THREE.Sprite | null;
  /** 0 = în picioare, 1 = dărâmată de tot. */
  private collapse: number;
  /** Șantierul, cât se reclădește. */
  private site: BuildingSite | null = null;

  constructor(
    readonly b: Building,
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
    this.siteLabel = label(look.siteName, barY + this.barH + (look.nameH ?? 0) * 0.85);
    this.update(0, true, null);
  }

  /** `rebuilt`: cât e gata dintr-o baracă pe care o reclădește jucătorul (0–1); null dacă nu se lucrează la ea. */
  update(dt: number, castleAlive: boolean, rebuilt: number | null): void {
    const { b, look } = this;
    if (rebuilt !== null) {
      this.site ??= new BuildingSite(this.model, this.group);
      this.site.update(this.height, rebuilt);
    } else if (this.site) {
      // Gata: zidurile sunt deja sus. (Dacă între timp a căzut castelul, rămân doar ruinele.)
      this.dispose();
      this.collapse = b.alive ? 0 : 1;
    }
    this.collapse = b.alive ? 0 : Math.min(1, this.collapse + dt / COLLAPSE_TIME);
    // Clădirea se prăbușește în pământ, apoi rămân doar ruinele.
    this.model.visible = this.collapse < 1 || rebuilt !== null;
    this.model.position.y = rebuilt !== null ? 0 : -this.height * 1.05 * this.collapse ** 2;
    this.model.rotation.z = rebuilt !== null ? 0 : 0.12 * this.collapse;
    this.rubble.visible = this.collapse > 0;

    const frac = rebuilt ?? Math.max(0, b.hp / b.maxHp);
    // Turnurile și barăcile neatinse nu-și arată bara, ca să nu încarce imaginea.
    const show = rebuilt !== null || (b.alive && (b.type === 'castle' || frac < 0.999));
    this.hpBg.visible = show;
    // Ancora sprite-ului e la marginea din stânga, ca bara să scadă spre stânga.
    this.hpFill.visible = show && frac > 0.005;
    this.hpFill.scale.set(look.barW * frac, this.barH, 1);
    this.hpFill.center.set(0.5 / Math.max(frac, 0.005), 0.5);
    this.hpFillMat.color.setHex(rebuilt !== null ? REBUILD_COLOR : frac > 0.6 ? HP_COLORS.good : frac > 0.3 ? HP_COLORS.mid : HP_COLORS.low);
    if (this.siteLabel) this.siteLabel.visible = rebuilt !== null;
    if (this.ruinsLabel) this.ruinsLabel.visible = !b.alive && castleAlive && rebuilt === null;
    if (!this.label) return;
    this.label.visible = b.alive || !this.ruinsLabel;
    this.label.material.opacity = b.alive ? 1 : 0.55;
  }

  /** Strânge șantierul, dacă e unul (restul îl eliberează CastleView). */
  dispose(): void {
    this.site?.dispose();
    this.site = null;
  }
}

/**
 * Șantierul unei barăci care se reclădește: zidurile cresc de jos în sus, între schele de lemn care urcă puțin înaintea
 * lor. Amândouă sunt tăiate cu câte un plan orizontal, la înălțimea la care s-a ajuns, deci merge cu orice model de baracă.
 */
class BuildingSite {
  private readonly finished: THREE.Material | THREE.Material[];
  private readonly wallsCut = new THREE.Plane(new THREE.Vector3(0, -1, 0));
  private readonly polesCut = new THREE.Plane(new THREE.Vector3(0, -1, 0));
  private readonly walls: THREE.Material;
  private readonly poles: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

  constructor(
    private readonly model: THREE.Mesh,
    parent: THREE.Group,
  ) {
    this.finished = model.material;
    const cutAt = (m: THREE.Material, plane: THREE.Plane) =>
      Object.assign(m, { clippingPlanes: [plane], clipShadows: true, side: THREE.DoubleSide });
    this.walls = cutAt((this.finished as THREE.Material).clone(), this.wallsCut);
    model.material = this.walls;
    this.poles = new THREE.Mesh(
      buildScaffold(model.geometry.boundingBox!),
      cutAt(new THREE.MeshLambertMaterial({ vertexColors: true }), this.polesCut),
    );
    this.poles.castShadow = true;
    parent.add(this.poles);
  }

  /** `height`: cât de înaltă e baraca întreagă; `done`: cât e gata din ea (0–1). */
  update(height: number, done: number): void {
    this.wallsCut.constant = height * done;
    this.polesCut.constant = height * Math.min(1, done + 0.35);
  }

  dispose(): void {
    this.model.material = this.finished;
    this.walls.dispose();
    this.poles.removeFromParent();
    this.poles.geometry.dispose();
    this.poles.material.dispose();
  }
}

/** Schele de lemn în jurul unei clădiri cu mărimile `box`: stâlpi, podine pe două rânduri și câte o contravântuire pe fiecare latură. */
function buildScaffold(box: THREE.Box3): THREE.BufferGeometry {
  const [WOOD, PLANK] = [0x7a5430, 0xa98252];
  const parts: THREE.BufferGeometry[] = [];
  const [w, h, d] = [box.max.x - box.min.x + 6, box.max.y * 0.92, box.max.z - box.min.z + 6];
  const [cx, cz] = [(box.max.x + box.min.x) / 2, (box.max.z + box.min.z) / 2];
  const add = (geo: THREE.BufferGeometry, color: number, along: boolean, u: number, y: number, side: number, tilt = 0) => {
    // `along`: latura merge pe z (altfel pe x); `u` = cât de departe pe ea față de mijloc.
    if (tilt) geo.rotateX(tilt);
    if (!along) geo.rotateY(Math.PI / 2);
    geo.translate(cx + (along ? (side * w) / 2 : u), y, cz + (along ? u : (side * d) / 2));
    parts.push(paint(geo, color));
  };
  for (const along of [true, false]) {
    const len = along ? d : w;
    const bays = Math.max(2, Math.round(len / 16));
    for (const side of [-1, 1]) {
      for (let i = 0; i <= bays; i++) add(new THREE.CylinderGeometry(0.9, 0.9, h, 6), WOOD, along, (i / bays - 0.5) * len, h / 2, side);
      for (const level of [0.45, 0.9]) add(new THREE.BoxGeometry(4, 1, len), PLANK, along, 0, h * level, side);
      const rise = h * 0.45;
      const bay = len / bays;
      add(new THREE.BoxGeometry(1, 1, Math.hypot(rise, bay)), WOOD, along, -len / 2 + bay / 2, rise / 2, side, -Math.atan2(rise, bay));
      add(new THREE.BoxGeometry(1, 1, Math.hypot(rise, bay)), WOOD, along, len / 2 - bay / 2, rise * 1.5, side, Math.atan2(rise, bay));
    }
  }
  return merge(parts);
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

/** Zidul din spatele castelului, pe partea fără culoar: un arc de cerc între cele două turnuri din spate. */
function buildWall(player: PlayerState): THREE.BufferGeometry {
  const style = ARCHITECTURE[player.civ.id];
  const { radius, halfAngle } = BACK_WALL;
  const back = backOf(player.castle);
  const from = Math.atan2(back.y, back.x) - halfAngle;
  const segments = Math.round((2 * halfAngle * radius) / 8);
  const step = (2 * halfAngle) / segments;
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < segments; i++) {
    const a = from + (i + 0.5) * step;
    for (const p of style.wall(step * radius * 1.04, i)) parts.push(place(p, Math.cos(a) * radius, 0, Math.sin(a) * radius, 0, -a));
  }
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
