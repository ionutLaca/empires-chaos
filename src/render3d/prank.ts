import * as THREE from 'three';
import { wx, wz } from './coords';

/**
 * FARSĂ TEMPORARĂ: un mesaj mare, scris pe iarbă, care apare după un minut de joc.
 * Pentru a o scoate, pune `PRANK = null` (sau șterge fișierul și cele două rânduri care îl folosesc în Renderer3D.ts).
 */
export const PRANK: { text: string; at: number } | null = { text: 'M**e Cosmin', at: 60 };

/** Unde stă textul: pe iarba dintre culoarul de jos și cel din mijloc, în dreapta (coordonatele simulării). */
const SPOT = { x: 1235, y: 1250 };
const WIDTH = 640;

/** Textul farsei, deasupra ierbii (desenat peste copaci, ca să se citească); e vizibil doar după `PRANK.at` secunde de joc. */
export class PrankText {
  readonly mesh: THREE.Mesh;
  private readonly texture: THREE.CanvasTexture;

  constructor(private readonly prank: { text: string; at: number }) {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 512;
    const g = canvas.getContext('2d')!;
    g.font = '900 300px Impact, "Arial Black", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 36;
    g.strokeStyle = '#1b1b1b';
    g.strokeText(prank.text, 1024, 270, 1960);
    g.fillStyle = '#ffe14d';
    g.fillText(prank.text, 1024, 270, 1960);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    const geo = new THREE.PlaneGeometry(WIDTH, WIDTH / 4).rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, depthTest: false }));
    this.mesh.position.set(wx(SPOT.x), 70, wz(SPOT.y));
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  update(time: number): void {
    this.mesh.visible = time >= this.prank.at;
    // Pulsează ușor, ca să atragă privirea.
    if (this.mesh.visible) this.mesh.scale.setScalar(1 + 0.04 * Math.sin(time * 4));
  }

  dispose(): void {
    this.texture.dispose();
  }
}
