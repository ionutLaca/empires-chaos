import * as THREE from 'three';
import { CASTLE_POS } from '../game/map';
import { HALF, wx, wz } from './coords';

const PITCH = THREE.MathUtils.degToRad(56);
const MIN_DIST = 110;
const MAX_DIST = 2600;
const ROTATE_SPEED = 1.6;
/**
 * Vederea castelului propriu: depărtarea camerei, aleasă ca să încapă toată cetatea, monumentul din spatele ei
 * și piața din centru, unde se întâlnesc primele valuri.
 */
const CASTLE_VIEW_DIST = 1150;
/** Cât de mult în fața castelului, spre centru, e mijlocul ecranului (așa castelul stă jos, nu pe mijloc). */
const CASTLE_VIEW_AHEAD = 205;

/** O vedere a camerei: punctul de pe sol din mijlocul ecranului, depărtarea față de el și rotirea hărții. */
export interface CameraView {
  x: number;
  z: number;
  distance: number;
  yaw: number;
}

/** Toată harta, cu sudul jos: acolo e castelul tău în singleplayer. */
export const MAP_VIEW: CameraView = { x: 0, z: 100, distance: 2200, yaw: 0 };

/**
 * Castelul de pe poziția `slot` în prim plan: camera stă în spatele lui, cu fața spre centrul hărții, deci pe ecran
 * castelul e jos, iar culoarul din mijloc urcă spre piață. Așa pornește fiecare jucător în multiplayer.
 */
export function castleView(slot: number): CameraView {
  const x = wx(CASTLE_POS[slot].x);
  const z = wz(CASTLE_POS[slot].y);
  const yaw = Math.atan2(x, z);
  return {
    x: x - Math.sin(yaw) * CASTLE_VIEW_AHEAD,
    z: z - Math.cos(yaw) * CASTLE_VIEW_AHEAD,
    distance: CASTLE_VIEW_DIST,
    yaw,
  };
}

/**
 * Cameră de strategie în timp real (ca în Warcraft 3): privește solul înclinat, de sus.
 * - mutare: tragi cu mouse-ul (click stânga) sau cu un deget, WASD / săgeți
 * - zoom: rotița mouse-ului (pe telefon: ciupit cu două degete)
 * - rotire: Q / E, tragi cu click dreapta, iar pe telefon rotești două degete
 *   sau ții apăsat butoanele ⟲ / ⟳ de pe hartă
 * - H: revine la vederea de la începutul meciului
 */
export class RtsCamera {
  readonly camera = new THREE.PerspectiveCamera(40, 1, 5, 8000);
  private tx = 0;
  private tz = 0;
  private distance = 0;
  private yaw = 0;
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, { x: number; y: number; button: number }>();
  private pinchDist = 0;
  private pinchAngle = 0;
  /** Rotire din butoanele de pe ecran (telefon): -1, 0 sau 1. */
  private buttonSpin = 0;
  /** Cutremurul camerei (castel prăbușit, Castle Wrath): cât de tare (unități de lume) și cât mai ține (secunde). */
  private shakeAmount = 0;
  private shakeLeft = 0;
  private readonly abort = new AbortController();

  /** `home`: vederea de la începutul meciului, la care revine tasta H. */
  constructor(
    private readonly dom: HTMLElement,
    private readonly home: CameraView = MAP_VIEW,
  ) {
    const opts = { signal: this.abort.signal };
    dom.addEventListener('wheel', this.onWheel, { ...opts, passive: false });
    dom.addEventListener('pointerdown', this.onPointerDown, opts);
    window.addEventListener('pointermove', this.onPointerMove, opts);
    window.addEventListener('pointerup', this.onPointerUp, opts);
    window.addEventListener('pointercancel', this.onPointerUp, opts);
    dom.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
    window.addEventListener('keydown', this.onKeyDown, opts);
    window.addEventListener('keyup', (e) => this.keys.delete(e.code), opts);
    window.addEventListener('blur', () => this.keys.clear(), opts);
    this.addRotateButtons(opts);
    this.reset();
    this.apply();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  reset(): void {
    this.tx = this.home.x;
    this.tz = this.home.z;
    this.distance = this.home.distance;
    this.yaw = this.home.yaw;
  }

  /**
   * Scutură puțin camera, `strength` = cât de tare (0..1), timp de `seconds`. Mai încet când camera e departe,
   * ca un cutremur să se simtă, nu să amețească.
   */
  shake(strength: number, seconds = 0.6): void {
    this.shakeAmount = Math.max(this.shakeAmount, strength * 9);
    this.shakeLeft = Math.max(this.shakeLeft, seconds);
  }

  /** dt în secunde reale (camera nu depinde de pauză sau de viteza jocului). */
  update(dt: number): void {
    this.shakeLeft = Math.max(0, this.shakeLeft - dt);
    if (this.shakeLeft === 0) this.shakeAmount = 0;
    const speed = this.distance * 0.9 * dt;
    let fwd = 0;
    let side = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) fwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) fwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) side += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) side -= 1;
    let spin = this.buttonSpin;
    if (this.keys.has('KeyQ')) spin += 1;
    if (this.keys.has('KeyE')) spin -= 1;
    this.yaw += spin * dt * ROTATE_SPEED;
    if (fwd || side) this.pan(side * speed, fwd * speed);
    this.apply();
  }

  dispose(): void {
    this.abort.abort();
  }

  /** Mută ținta camerei: dx spre dreapta ecranului, dz spre „înainte” (în sus pe ecran). */
  private pan(right: number, forward: number): void {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    this.tx += right * cos - forward * sin;
    this.tz += -right * sin - forward * cos;
    const lim = HALF + 160;
    this.tx = THREE.MathUtils.clamp(this.tx, -lim, lim);
    this.tz = THREE.MathUtils.clamp(this.tz, -lim, lim);
  }

  private apply(): void {
    const horiz = this.distance * Math.cos(PITCH);
    this.camera.position.set(
      this.tx + Math.sin(this.yaw) * horiz,
      this.distance * Math.sin(PITCH),
      this.tz + Math.cos(this.yaw) * horiz,
    );
    this.camera.lookAt(this.tx, 0, this.tz);
    if (this.shakeAmount > 0) {
      // Scade spre final (pătratul timpului rămas), cu o mișcare la întâmplare în fiecare cadru.
      const k = this.shakeAmount * Math.min(1, this.shakeLeft / 0.4) ** 2 * Math.sqrt(this.distance / 1000);
      this.camera.position.x += (Math.random() - 0.5) * 2 * k;
      this.camera.position.y += (Math.random() - 0.5) * 2 * k;
      this.camera.position.z += (Math.random() - 0.5) * 2 * k;
    }
  }

  /** Câte unități de lume înseamnă un pixel pe ecran, la ținta camerei. */
  private worldPerPixel(): number {
    const h = this.dom.clientHeight || 1;
    return (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / h;
  }

  private zoom(factor: number): void {
    this.distance = THREE.MathUtils.clamp(this.distance * factor, MIN_DIST, MAX_DIST);
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.zoom(Math.exp(e.deltaY * 0.0012));
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.dom.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
    if (this.pointers.size === 2) this.startPinch();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pointers.size === 2) {
      // Două degete: depărtarea lor face zoom, rotirea lor rotește camera.
      const spread = this.pointerSpread();
      const angle = this.pointerAngle();
      if (this.pinchDist > 0 && spread > 0) {
        this.zoom(this.pinchDist / spread);
        let turn = angle - this.pinchAngle;
        if (turn > Math.PI) turn -= 2 * Math.PI;
        if (turn < -Math.PI) turn += 2 * Math.PI;
        this.yaw -= turn; // harta se rotește odată cu degetele
      }
      this.pinchDist = spread;
      this.pinchAngle = angle;
      return;
    }
    if (p.button === 2) {
      this.yaw -= dx * 0.006;
    } else {
      const k = this.worldPerPixel();
      this.pan(-dx * k, dy * k / Math.sin(PITCH));
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 2) this.startPinch();
    else this.pinchDist = 0;
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'KeyH') this.reset();
    else this.keys.add(e.code);
  };

  private startPinch(): void {
    this.pinchDist = this.pointerSpread();
    this.pinchAngle = this.pointerAngle();
  }

  private pointerSpread(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  /** Unghiul liniei dintre cele două degete (sens trigonometric pe ecran). */
  private pointerAngle(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.atan2(-(b.y - a.y), b.x - a.x) : 0;
  }

  /** Butoane ⟲ / ⟳ peste hartă, afișate doar pe ecrane tactile (vezi CSS). */
  private addRotateButtons(opts: AddEventListenerOptions): void {
    const host = this.dom.parentElement;
    if (!host) return;
    const box = document.createElement('div');
    box.className = 'cam-rotate';
    const make = (label: string, title: string, dir: number): void => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.setAttribute('aria-label', title);
      const stop = (): void => {
        if (this.buttonSpin === dir) this.buttonSpin = 0;
      };
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        b.setPointerCapture?.(e.pointerId);
        this.buttonSpin = dir;
      }, opts);
      b.addEventListener('pointerup', stop, opts);
      b.addEventListener('pointercancel', stop, opts);
      b.addEventListener('lostpointercapture', stop, opts);
      b.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
      box.append(b);
    };
    make('⟲', 'Rotate camera left', 1);
    make('⟳', 'Rotate camera right', -1);
    host.append(box);
    this.abort.signal.addEventListener('abort', () => box.remove());
  }
}
