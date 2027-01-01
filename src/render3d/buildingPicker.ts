import * as THREE from 'three';
import type { FortressBuilding } from '../fortress';
import type { Building, PlayerState } from '../game/sim';
import { wx, wz } from './coords';
import { setInnerRadius } from './materials';

/** Cât de departe (în pixeli) de marginea clădirii poți apăsa ca s-o alegi totuși: degetul e mai mare decât baraca. */
const REACH_PX = 24;
/**
 * Forma clădirii, când căutăm ce e sub cursor: înălțimea și cât din raza de la sol are sus (castelul se îngustează, altfel
 * ar acoperi și baraca din spatele lui). `ring`: unde începe inelul din jurul ei (de la centru).
 */
const SHAPE = { castle: { height: 85, top: 0.6, ring: 70 }, barracks: { height: 40, top: 1, ring: 35 } };
/** Cât de gros e inelul clădirii alese, cu tot cu marginea închisă la culoare de pe fiecare parte, când camera e sus. */
const RING_WIDTH = 8;
const RING_EDGE = 2;
/** Cât ține zvâcnirea inelului la fiecare alegere (secunde). */
const PULSE_SECONDS = 0.45;

interface Spot {
  building: FortressBuilding;
  base: THREE.Vector3;
  radius: number;
  height: number;
  /** Raza de sus. */
  top: number;
  /** Inelul plin, al clădirii alese (linia albă și marginea ei), și cel subțire, de la hover și din primul meci. */
  selected: THREE.Group;
  line: FlatRing;
  edge: FlatRing;
  thin: FlatRing;
}

/**
 * Clădirile jucătorului din acest browser se aleg apăsându-le pe hartă. Clasa găsește clădirea de sub cursor
 * și desenează pe sol inelele: unul alb în jurul celei alese, altul subțire la cea de sub mouse.
 */
export class BuildingPicker {
  readonly group = new THREE.Group();
  private readonly spots: Spot[];
  private hovered: FortressBuilding | null = null;
  private hinting = false;
  private pulse = 0;
  private signs = 1;
  private time = 0;

  constructor(player: PlayerState) {
    const spot = (building: FortressBuilding, b: Building): Spot => {
      const { height, top, ring } = SHAPE[b.type === 'castle' ? 'castle' : 'barracks'];
      const base = new THREE.Vector3(wx(b.x), 0, wz(b.y));
      const selected = new THREE.Group();
      // Marginea închisă la culoare ține inelul vizibil și pe piatră, și pe iarbă.
      const edge = flatRing(ring - RING_EDGE, ring + RING_WIDTH + RING_EDGE, 0x15120c, 0.7, 1.2);
      const line = flatRing(ring, ring + RING_WIDTH, 0xffffff, 0.95, 1.4);
      selected.add(edge, line);
      selected.visible = false;
      const thin = flatRing(ring + 2, ring + 5, 0xffffff, 0.8, 1.3);
      thin.visible = false;
      for (const o of [selected, thin]) {
        o.position.add(base);
        this.group.add(o);
      }
      return { building, base, radius: b.radius, height, top: b.radius * top, selected, line, edge, thin };
    };
    this.spots = [spot('castle', player.castle), ...player.barracks.map((b) => spot(b.lane, b))];
  }

  /** Clădirea de sub punctul (x, y) de pe ecran, sau cea mai apropiată, dacă e la cel mult REACH_PX de ea. */
  at(x: number, y: number, camera: THREE.PerspectiveCamera, screen: DOMRect): FortressBuilding | null {
    /** Un punct din fața camerei (în coordonatele ei: privește spre -z), pe ecran. */
    const toScreen = (p: THREE.Vector3) => {
      const q = p.clone().applyMatrix4(camera.projectionMatrix);
      return { x: screen.left + ((q.x + 1) / 2) * screen.width, y: screen.top + ((1 - q.y) / 2) * screen.height };
    };
    /** Câți pixeli are o unitate de lume aflată la distanța 1 de cameră. */
    const focal = (camera.projectionMatrix.elements[0] * screen.width) / 2;
    const near = -camera.near;
    let best: FortressBuilding | null = null;
    let bestGap = REACH_PX;
    for (const s of this.spots) {
      const foot = s.base.clone().applyMatrix4(camera.matrixWorldInverse);
      const top = s.base.clone().setY(s.height).applyMatrix4(camera.matrixWorldInverse);
      // Ce e în spatele camerei (foarte aproape de sol) ar apărea pe ecran răsturnat: păstrăm doar partea din față.
      if (foot.z > near && top.z > near) continue;
      if (foot.z > near) foot.lerp(top, (foot.z - near) / (foot.z - top.z));
      else if (top.z > near) top.lerp(foot, (top.z - near) / (top.z - foot.z));
      // Clădirea, văzută ca o coloană: distanța până la axa ei, minus raza (în pixeli) în dreptul acela.
      const a = toScreen(foot);
      const b = toScreen(top);
      const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / len2));
      const radius = focal * (((1 - t) * s.radius) / -foot.z + (t * s.top) / -top.z);
      const gap = Math.hypot(x - a.x - t * (b.x - a.x), y - a.y - t * (b.y - a.y)) - radius;
      if (gap <= bestGap) {
        bestGap = gap;
        best = s.building;
      }
    }
    return best;
  }

  /** Arată inelul clădirii alese; el zvâcnește la fiecare apăsare, și când alegi aceeași clădire. */
  select(building: FortressBuilding): void {
    this.pulse = 1;
    this.hinting = false;
    for (const s of this.spots) s.selected.visible = s.building === building;
  }

  hover(building: FortressBuilding | null): void {
    this.hovered = building;
  }

  /** Inele subțiri la toate clădirile, până la prima alegere: se vede care se pot apăsa. */
  hint(on: boolean): void {
    this.hinting = on;
  }

  /** `signs`: cât din grosimea întreagă are inelul clădirii alese (Eye.signs); se mută doar marginea dinăuntru. */
  update(dt: number, signs: number): void {
    if (signs !== this.signs) {
      this.signs = signs;
      for (const { line, edge } of this.spots) {
        const inner = line.geometry.parameters.outerRadius - RING_WIDTH * signs;
        setInnerRadius(line.geometry, inner);
        setInnerRadius(edge.geometry, inner - RING_EDGE * signs);
      }
    }
    this.time += dt;
    this.pulse = Math.max(0, this.pulse - dt / PULSE_SECONDS);
    for (const s of this.spots) {
      s.selected.scale.setScalar(1 + 0.3 * this.pulse);
      s.thin.visible = !s.selected.visible && (this.hinting || this.hovered === s.building);
      s.thin.material.opacity = this.hovered === s.building ? 0.9 : 0.55 + 0.3 * Math.sin(this.time * 4);
    }
  }
}

type FlatRing = THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;

/** Un inel pe sol. `polygonOffset` îl ține deasupra drumurilor (și ele trase spre cameră, în terrain.ts) și de departe. */
function flatRing(inner: number, outer: number, color: number, opacity: number, y: number): FlatRing {
  return new THREE.Mesh(
    new THREE.RingGeometry(inner, outer, 64).rotateX(-Math.PI / 2).translate(0, y, 0),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
  );
}
