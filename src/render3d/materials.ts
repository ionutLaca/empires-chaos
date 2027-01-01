import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Colorează toate vârfurile unei geometrii (pentru materiale cu vertexColors). */
export function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.getAttribute('position').count;
  const data = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    data[i * 3] = c.r;
    data[i * 3 + 1] = c.g;
    data[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(data, 3));
  return geo;
}

/** Combină mai multe piese într-o singură geometrie (mai puține apeluri de desenare). */
export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // Unele forme (ex. dodecaedrul) nu au index; dacă le amestecăm, le aducem pe toate la forma fără index.
  const mixed = parts.some((p) => p.index) && parts.some((p) => !p.index);
  const ready = mixed ? parts.map((p) => (p.index ? p.toNonIndexed() : p)) : parts;
  const geo = mergeGeometries(ready, false);
  if (!geo) throw new Error('Could not merge geometries');
  for (const p of new Set([...parts, ...ready])) p.dispose();
  return geo;
}

/** Mută / rotește o geometrie și o întoarce (pentru construit modele din piese). */
export function place(
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  if (rx) geo.rotateX(rx);
  if (ry) geo.rotateY(ry);
  if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  return geo;
}

/** Mută marginea dinăuntru a unui inel culcat pe sol la raza `inner`; cea dinafară rămâne pe loc. */
export function setInnerRadius(ring: THREE.RingGeometry, inner: number): void {
  // Primul rând de puncte e marginea dinăuntru, al doilea cea dinafară.
  const at = ring.getAttribute('position');
  const row = at.count / 2;
  const k = inner / ring.parameters.outerRadius;
  for (let i = 0; i < row; i++) at.setXYZ(i, at.getX(row + i) * k, at.getY(row + i), at.getZ(row + i) * k);
  at.needsUpdate = true;
}
