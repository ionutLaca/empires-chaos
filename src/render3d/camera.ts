import * as THREE from 'three';
import { HALF } from './coords';

const PITCH = THREE.MathUtils.degToRad(56);
const MIN_DIST = 110;
const MAX_DIST = 2600;
const DEFAULT = { x: 0, z: 100, distance: 2200, yaw: 0 };
const ROTATE_SPEED = 1.6;

/**
 * Cameră de strategie în timp real (ca în Warcraft 3): privește solul înclinat, de sus.
 * - mutare: tragi cu mouse-ul (click stânga) sau cu un deget, WASD / săgeți
 * - zoom: rotița mouse-ului (pe telefon: ciupit cu două degete)
 * - rotire: Q / E, tragi cu click dreapta, iar pe telefon rotești două degete
 *   sau ții apăsat butoanele ⟲ / ⟳ de pe hartă
 * - H: revine la vederea inițială
 */
export class RtsCamera {
  readonly camera = new THREE.PerspectiveCamera(40, 1, 5, 8000);
  private tx = DEFAULT.x;
  private tz = DEFAULT.z;
  private distance = DEFAULT.distance;
  private yaw = DEFAULT.yaw;
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, { x: number; y: number; button: number }>();
  private pinchDist = 0;
  private pinchAngle = 0;
  /** Rotire din butoanele de pe ecran (telefon): -1, 0 sau 1. */
  private buttonSpin = 0;
  private readonly abort = new AbortController();

  constructor(private readonly dom: HTMLElement) {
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
    this.apply();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  reset(): void {
    this.tx = DEFAULT.x;
    this.tz = DEFAULT.z;
    this.distance = DEFAULT.distance;
    this.yaw = DEFAULT.yaw;
  }

  /** dt în secunde reale (camera nu depinde de pauză sau de viteza jocului). */
  update(dt: number): void {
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
