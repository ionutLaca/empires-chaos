import * as THREE from 'three';
import { CASTLE_POS } from '../game/map';
import { HALF, wx, wz } from './coords';

const PITCH = THREE.MathUtils.degToRad(56);
/** Până unde urcă ce e pe hartă (acoperișurile și vrăjile care cad pe ele): nimic nu e mai aproape de cameră. */
const TALLEST = 200;
const MIN_DIST = 110;
const MAX_DIST = 2600;
const ROTATE_SPEED = 1.6;
/** Câți pixeli se poate mișca mouse-ul sau degetul între apăsare și ridicare ca să fie tot un click, nu o tragere a hărții. */
const CLICK_SLOP = { mouse: 6, touch: 10 };
/**
 * Vederea castelului propriu: camera stă cât mai aproape, ca să se vadă detaliile, dar să încapă toată cetatea
 * (castelul, barăcile, turnurile și zidul din spate).
 */
const CASTLE_VIEW_DIST = 700;
/** Cât de mult în fața castelului, spre centru, e mijlocul ecranului (așa castelul stă jos, nu pe mijloc). */
const CASTLE_VIEW_AHEAD = 80;
/** Pe o hartă mai îngustă de atât (lățime / înălțime) camera stă mai sus, ca să încapă și turnurile din lateral. */
const CASTLE_VIEW_ASPECT = 0.75;
/**
 * Coborârea de la începutul meciului pornește puțin mai de sus decât MAP_VIEW, ca pe harta pătrată de pe telefon să
 * încapă întregi și castelele din lateral.
 */
const INTRO_DIST = 2400;
/** Pe o hartă mai îngustă de atât (lățime / înălțime; de ex. jocul pe jumătate de ecran) pornește de și mai sus... */
const INTRO_ASPECT = 0.87;
/** ...dar nu din ceață. Pe o tabletă ținută în picioare, castelele din lateral rămân deci în afara ecranului. */
const INTRO_MAX_DIST = 3200;
/**
 * Cât stă camera sus, ca să vezi unde sunt ceilalți (secunde). Pe ecran se văd cam 0,5: primele două cadre, cât se
 * construiește scena, consumă până la 0,2.
 */
const INTRO_HOLD = 0.7;
/** Cât ține apoi coborârea până la castelul tău (secunde). */
const INTRO_DESCENT = 1.2;

/** De la de câte ori depărtarea de „acasă” se văd și luptele de pe culoare, nu doar cetatea. */
const ABOVE = 2;

/** Un castel desenat, nu un caracter ca ⟲: arată la fel pe orice telefon. (O casă ar părea butonul de meniu.) */
export const CASTLE_ICON =
  '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">' +
  '<path d="M3 21V4h4v3h3V4h4v3h3V4h4v17h-6.5v-4a2.5 2.5 0 0 0-5 0v4z"/></svg>';

/** O vedere a camerei: punctul de pe sol din mijlocul ecranului, depărtarea față de el și rotirea hărții. */
interface CameraView {
  x: number;
  z: number;
  distance: number;
  yaw: number;
}

/** Toată harta, cu sudul jos: vederea celui care doar privește un meci între calculatoare. */
const MAP_VIEW: CameraView = { x: 0, z: 100, distance: 2200, yaw: 0 };

/**
 * Castelul de pe poziția `slot` în prim plan: camera stă în spatele lui, cu fața spre centrul hărții, deci pe ecran
 * castelul e jos, iar culoarul din mijloc urcă spre piață. Așa începe meciul pentru fiecare jucător.
 * `aspect`: forma hărții de pe ecran (lățime / înălțime).
 */
function castleView(slot: number, aspect: number): CameraView {
  const x = wx(CASTLE_POS[slot].x);
  const z = wz(CASTLE_POS[slot].y);
  const yaw = Math.atan2(x, z);
  // Când urcă, camera privește și mai în față: pe înălțimea ecranului, cetatea rămâne la locul ei.
  const k = Math.max(1, CASTLE_VIEW_ASPECT / aspect);
  return {
    x: x - Math.sin(yaw) * CASTLE_VIEW_AHEAD * k,
    z: z - Math.cos(yaw) * CASTLE_VIEW_AHEAD * k,
    distance: homeDistance(aspect),
    yaw,
  };
}

/** Cât de departe stă camera în vederea castelului propriu, pe o hartă de forma asta (lățime / înălțime). */
export function homeDistance(aspect: number): number {
  return CASTLE_VIEW_DIST * Math.max(1, CASTLE_VIEW_ASPECT / aspect);
}

/**
 * Cameră de strategie în timp real (ca în Warcraft 3): privește solul înclinat, de sus.
 * - mutare: tragi cu mouse-ul (click stânga) sau cu un deget, WASD / săgeți
 * - zoom: rotița mouse-ului (pe telefon: ciupit cu două degete)
 * - rotire: Q / E, tragi cu click dreapta, iar pe telefon rotești două degete
 *   sau ții apăsat butoanele ⟲ / ⟳ de pe hartă
 * - H: revine „acasă” (la castelul tău, unde te duce și butonul cu castelul, pe telefon)
 * O apăsare scurtă, fără mișcare, nu e un gest al camerei (`dragged`): cu ea se aleg clădirile (Renderer3D).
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
  /** Unde a început apăsarea de acum (sau ultima). */
  private pressedAt = { x: 0, y: 0 };
  /** True dacă apăsarea de acum (sau ultima) a mișcat camera: ai tras sau ai folosit două degete, deci nu e un click. */
  dragged = false;
  /** Jucătorul s-a uitat deja de sus, de unde se văd luptele (nu se mai schimbă la întoarcerea „acasă”)... */
  zoomedOut = false;
  /** ...apoi s-a întors la castelul lui sau s-a apropiat iar. */
  cameBack = false;
  /** Rotire din butoanele de pe ecran (telefon): -1, 0 sau 1. */
  private buttonSpin = 0;
  /** Cutremurul camerei (castel prăbușit, Castle Wrath): cât de tare (unități de lume) și cât mai ține (secunde). */
  private shakeAmount = 0;
  private shakeLeft = 0;
  /** De câte secunde a început coborârea; null când camera nu mai coboară singură. */
  private introTime: number | null = null;
  private readonly abort = new AbortController();

  /**
   * `homeSlot`: poziția castelului tău, la care pornește camera și revine tasta H (-1 = doar privești: toată harta).
   * `intro`: camera pornește în schimb de la toată harta, cu castelul tău jos, și coboară singură la el.
   */
  constructor(
    private readonly dom: HTMLElement,
    private readonly homeSlot = -1,
    intro = false,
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
    this.addButtons(opts);
    this.reset();
    if (intro) this.introTime = 0;
    this.update(0);
  }

  setAspect(aspect: number): void {
    const { x, z, distance, yaw } = this.home;
    const untouched = this.tx === x && this.tz === z && this.distance === distance && this.yaw === yaw;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    // Cât timp nu ai mișcat camera, vederea se potrivește cu noua formă a hărții (de ex. ai întors telefonul).
    if (untouched) this.reset();
  }

  reset(): void {
    const { x, z, distance, yaw } = this.home;
    this.introTime = null;
    this.cameBack = this.zoomedOut;
    this.tx = x;
    this.tz = z;
    this.distance = distance;
    this.yaw = yaw;
  }

  /** „Acasă”, pe harta de acum: castelul tău sau, dacă doar privești, toată harta. */
  private get home(): CameraView {
    return this.homeSlot < 0 ? MAP_VIEW : castleView(this.homeSlot, this.camera.aspect);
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
    let fwd = 0;
    let side = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) fwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) fwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) side += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) side -= 1;
    let spin = this.buttonSpin;
    if (this.keys.has('KeyQ')) spin += 1;
    if (this.keys.has('KeyE')) spin -= 1;
    if (fwd || side || spin) this.skipIntro();
    this.playIntro(dt);
    const speed = this.distance * 0.9 * dt;
    this.yaw += spin * dt * ROTATE_SPEED;
    if (fwd || side) this.pan(side * speed, fwd * speed);
    this.apply();
  }

  dispose(): void {
    this.abort.abort();
  }

  /** Coborârea de la începutul meciului: camera stă o clipă deasupra hărții, apoi coboară drept la `home`. */
  private playIntro(dt: number): void {
    if (this.introTime === null) return;
    this.introTime += dt;
    const { x, z, distance, yaw } = this.home;
    const top = Math.min(INTRO_MAX_DIST, INTRO_DIST * Math.max(1, INTRO_ASPECT / this.camera.aspect));
    const k = THREE.MathUtils.smoothstep(this.introTime, INTRO_HOLD, INTRO_HOLD + INTRO_DESCENT);
    this.tx = THREE.MathUtils.lerp(Math.sin(yaw) * MAP_VIEW.z, x, k);
    this.tz = THREE.MathUtils.lerp(Math.cos(yaw) * MAP_VIEW.z, z, k);
    this.distance = THREE.MathUtils.lerp(top, distance, k);
    if (k === 1) this.introTime = null;
  }

  /** Jucătorul mișcă el camera: sărim direct la `home`, ca să nu rămână agățată la jumătatea drumului. */
  private skipIntro(): void {
    if (this.introTime !== null) this.reset();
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
    // Placa video ține adâncimea cu atât mai fin cu cât începe mai aproape de ce se vede. Dacă ar începe mereu de lângă
    // cameră, de sus un relief de pe zid ar ajunge la aceeași adâncime cu zidul și ar pâlpâi.
    this.camera.near = Math.max(5, 0.7 * (this.camera.position.y - TALLEST));
    this.camera.updateProjectionMatrix();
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
    const { distance } = this.home;
    if (this.distance > distance * ABOVE) this.zoomedOut = true;
    else if (this.distance < distance * 1.2) this.cameBack = this.zoomedOut;
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.skipIntro();
    this.zoom(Math.exp(e.deltaY * 0.0012));
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.dom.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
    this.dragged = this.pointers.size > 1;
    this.pressedAt = { x: e.clientX, y: e.clientY };
    if (this.pointers.size === 2) this.startPinch();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (dx || dy) this.skipIntro();
    p.x = e.clientX;
    p.y = e.clientY;
    const slop = e.pointerType === 'mouse' ? CLICK_SLOP.mouse : CLICK_SLOP.touch;
    if (Math.hypot(e.clientX - this.pressedAt.x, e.clientY - this.pressedAt.y) > slop) this.dragged = true;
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

  /**
   * Butoanele de peste hartă, afișate doar pe ecrane tactile (vezi CSS): ⟲ / ⟳ și, când „acasă” e castelul tău
   * (deci joci, nu doar privești), cel cu castelul, care ține loc de tasta H.
   */
  private addButtons(opts: AddEventListenerOptions): void {
    const host = this.dom.parentElement;
    if (!host) return;
    const button = (icon: string, title: string): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = icon;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
      return b;
    };
    const place = (className: string, ...buttons: HTMLButtonElement[]): void => {
      const box = document.createElement('div');
      box.className = className;
      box.append(...buttons);
      host.append(box);
      this.abort.signal.addEventListener('abort', () => box.remove());
    };

    // Se țin apăsate cât vrei să se rotească harta.
    const rotate = (icon: string, title: string, dir: number): HTMLButtonElement => {
      const b = button(icon, title);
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
      return b;
    };
    place('cam-rotate', rotate('⟲', 'Rotate camera left', 1), rotate('⟳', 'Rotate camera right', -1));

    if (this.homeSlot < 0) return;
    const castle = button(CASTLE_ICON, 'Move camera to your castle');
    castle.addEventListener('click', () => this.reset(), opts);
    // Cu alt deget deja pe hartă, sau când atingerea închide o explicație „i”, `click` nu mai ajunge la buton.
    castle.addEventListener('pointerup', (e) => {
      if (castle.contains(document.elementFromPoint(e.clientX, e.clientY))) this.reset();
    }, opts);
    place('cam-castle', castle);
  }
}
