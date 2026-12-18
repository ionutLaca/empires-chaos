import * as THREE from 'three';
import { CENTER, CORNER_POS } from '../game/map';
import { wx, wz } from './coords';

/**
 * FARSĂ: un text mic care apare din când în când în mijlocul unuia din cele 4 pătrate de iarbă dintre culoare
 * (ales la întâmplare), stă câteva secunde și dispare. E doar grafică: nu schimbă nimic în joc.
 *
 * Acum e OPRITĂ (`null`): codul rămâne pentru alte texte pe viitor. Ca s-o pornești, pune aici textul dorit,
 * de exemplu `'M**e Prajica'` (textul de până acum).
 */
export const PRANK_TEXT: string | null = null;

/** Lățimea textului pe hartă (farsa veche avea 640). */
const WIDTH = 160;
const HEIGHT = WIDTH / 4;
/** Prima apariție, după atâtea secunde de joc (la întâmplare între cele două valori)... */
const FIRST: [number, number] = [15, 35];
/** ...apoi din nou, după încă atâtea secunde. */
const GAP: [number, number] = [20, 45];
/** Cât stă pe hartă și cât durează apariția / dispariția. */
const SHOW = 6;
const FADE = 0.6;
/**
 * Stă chiar pe sol (așa apare pe ecran exact deasupra pătratului de iarbă, din orice unghi al camerei),
 * dar e desenat peste copaci, ca să se citească.
 */
const LIFT = 2;

const between = ([a, b]: [number, number]) => a + Math.random() * (b - a);

/** Mijlocul celor 4 pătrate de iarbă dintre culoare: la jumătatea drumului dintre centrul hărții și fiecare colț. */
const SQUARES = CORNER_POS.map((c) => ({ x: (c.x + CENTER.x) / 2, y: (c.y + CENTER.y) / 2 }));

/** Textul farsei. Timpul e cel al jocului: stă pe pauză și merge mai repede la 2x / 4x. */
export class PrankText {
  readonly mesh: THREE.Mesh;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.MeshBasicMaterial;
  private nextAt = between(FIRST);
  private shownAt = -Infinity;
  private square = -1;

  constructor(text: string) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 256;
    const g = canvas.getContext('2d')!;
    g.font = '900 150px Impact, "Arial Black", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 20;
    g.strokeStyle = '#1b1b1b';
    g.strokeText(text, 512, 135, 980);
    g.fillStyle = '#ffe14d';
    g.fillText(text, 512, 135, 980);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.material = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, depthTest: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH, HEIGHT).rotateX(-Math.PI / 2), this.material);
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  update(time: number): void {
    if (time >= this.nextAt) {
      // Apare în alt pătrat decât data trecută, ușor rotit, ca scris de mână pe iarbă.
      const others = SQUARES.map((_s, i) => i).filter((i) => i !== this.square);
      this.square = others[Math.floor(Math.random() * others.length)];
      const spot = SQUARES[this.square];
      this.mesh.position.set(wx(spot.x), LIFT, wz(spot.y));
      this.mesh.rotation.y = (Math.random() - 0.5) * 0.35;
      this.shownAt = time;
      this.nextAt = time + SHOW + between(GAP);
    }
    const age = time - this.shownAt;
    this.mesh.visible = age >= 0 && age <= SHOW;
    if (!this.mesh.visible) return;
    this.material.opacity = Math.min(1, age / FADE, (SHOW - age) / FADE);
    this.mesh.scale.setScalar(1 + 0.05 * Math.sin(age * 5));
  }

  dispose(): void {
    this.texture.dispose();
  }
}
