import * as THREE from 'three';
import { homeDistance, maxDistance } from '../camera';

/** Cât se micșorează cel mult semnele de peste hartă și sub ce depărtare a camerei începe asta (vezi Eye.signs). */
const SIGNS = { distance: 1150, min: 0.3 };
/**
 * Numele castelelor: până la de câte ori depărtarea vederii de început nu se văd deloc și de la cât se văd întregi. Limita
 * de zoom out trebuie să rămână mai sus de `full` pe orice ecran, altfel numele nu s-ar vedea niciodată bine.
 */
const NAMES = { gone: 1.1, full: 1.3 };

/**
 * Cât de tare prind soldații culoarea echipei când camera e sus de tot și de la ce parte din înălțimea aceea începe.
 * Mai aproape își păstrează culorile istorice (cerut de utilizator); și vederea castelului, la 0,75, e mai aproape.
 */
const TINT = { max: 0.72, from: 0.8 };

/** Ce vede camera în cadrul acesta: de aici află unitățile și copacii ce să deseneze și cât de detaliat. */
export class Eye {
  readonly frustum = new THREE.Frustum();
  /** Cât de departe e camera de locul de pe sol spre care privește. */
  distance = 0;
  /** Cât de tare bate culoarea echipei pe soldați: doar când camera e sus de tot, de unde altfel nu s-ar mai deosebi. */
  readonly tint = { value: 0 };
  /** La fel, pe acoperișuri. Acolo crește încet: la începutul meciului se văd întâi țigla și paiele. */
  readonly roofs = { value: 0 };
  /**
   * Cât din mărimea lor întreagă au semnele de peste hartă (barele clădirilor, numele castelelor, inelele de pe sol). Când
   * vii aproape se micșorează odată cu depărtarea, deci pe ecran rămân la fel de mari și nu acoperă clădirile și eroii.
   */
  signs = 1;
  /**
   * Cât de bine se văd numele castelelor: 1 de sus, unde îți spun al cui e fiecare, 0 la vederea de început a meciului și
   * mai aproape, unde ar acoperi unitățile și ce se întâmplă în cetate.
   */
  names = 0;
  /** Câte unități de lume are un pixel de pe ecran, la o unitate depărtare de cameră. */
  private pixel = 0;
  private readonly from = new THREE.Vector3();
  private readonly view = new THREE.Matrix4();
  private readonly last = new THREE.Matrix4();
  private readonly ahead = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly watchers = new Set<() => void>();

  /** `fn` e apelată de fiecare dată când se mișcă camera (și o dată acum). Întoarce funcția care oprește asta. */
  onMove(fn: () => void): () => void {
    this.watchers.add(fn);
    fn();
    return () => this.watchers.delete(fn);
  }

  /** `height`: câți pixeli are harta pe înălțime. */
  look(camera: THREE.PerspectiveCamera, height: number): void {
    camera.updateMatrixWorld();
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!this.view.equals(this.last)) this.move(camera);
    this.pixel = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / height;
  }

  /** Câte unități de lume are un pixel de pe ecran, la locul `at`. */
  pixelAt(at: THREE.Vector3): number {
    return this.pixel * Math.max(1, this.offset.subVectors(at, this.from).dot(this.ahead));
  }

  private move(camera: THREE.PerspectiveCamera): void {
    this.last.copy(this.view);
    this.frustum.setFromProjectionMatrix(this.view);
    this.from.copy(camera.position);
    this.distance = camera.position.y / Math.max(0.1, -camera.getWorldDirection(this.ahead).y);
    this.signs = THREE.MathUtils.clamp(this.distance / SIGNS.distance, SIGNS.min, 1);
    this.names = THREE.MathUtils.smoothstep(this.distance / homeDistance(camera.aspect), NAMES.gone, NAMES.full);
    const highest = maxDistance(camera.aspect);
    this.tint.value = TINT.max * THREE.MathUtils.smoothstep(this.distance, highest * TINT.from, highest);
    this.roofs.value = THREE.MathUtils.clamp((this.distance - 260) / 630, 0, 0.72) * THREE.MathUtils.lerp(0.5, 0.85, THREE.MathUtils.smoothstep(this.distance, 700, 1600));
    for (const fn of this.watchers) fn();
  }
}
