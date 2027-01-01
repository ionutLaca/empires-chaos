import * as THREE from 'three';
import type { BuildingPart, Pack, Shape } from './pack';

/** Clădirile unui imperiu, citite din pachet; toate folosesc aceeași textură. */
export interface BuildingModels {
  shapes: Record<BuildingPart, Shape>;
  /** Cât loc ocupă fiecare pe sol (jumătate din adâncime și din lățime). */
  feet: Partial<Record<BuildingPart, [long: number, wide: number]>>;
  /** Lungimea unei bucăți de zid. */
  wallLength: number;
  map: THREE.Texture;
  mask: THREE.Texture;
}

const PARTS: BuildingPart[] = ['castle', 'tower', 'barracks', 'wall'];

export async function readBuildings(pack: Pack): Promise<BuildingModels> {
  const [map, mask] = await Promise.all([pack.texture('buildings', true), pack.texture('buildings_m', false)]);
  map.anisotropy = 8;
  const shapes = Object.fromEntries(PARTS.map((part) => [part, pack.shape(pack.head.buildings[part]!)])) as BuildingModels['shapes'];
  const feet = Object.fromEntries(PARTS.map((part) => [part, pack.head.buildings[part]!.foot]));
  return { shapes, feet, wallLength: pack.head.buildings.wall!.length!, map, mask };
}

/**
 * Culoarea jucătorului pe clădiri: întreagă pe steaguri și scuturi (unde o cere masca) și, când camera e sus, puțin peste
 * tot ce privește în sus: acoperișurile și coama zidului.
 */
const TEAM = `
vec3 wall = texture2D(map, vMapUv).rgb * mix(uTeam * 1.4, vec3(1.), texture2D(alphaMap, vAlphaMapUv).g);
float roof = smoothstep(.3, .9, abs(dot(normalize(vNormal), viewMatrix[1].xyz)));
diffuseColor.rgb *= mix(wall, uTeam * (.45 + 1.6 * dot(wall, vec3(.33))), roof * uRoofs);
`;

/** Materialul clădirilor unui jucător: textura imperiului (eliberată odată cu el), cu culoarea lui. `roofs`: Eye.roofs. */
export function buildingMaterial({ map, mask }: BuildingModels, color: number, roofs: { value: number }): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ map, alphaMap: mask, side: THREE.DoubleSide });
  const team = { value: new THREE.Color(color) };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTeam = team;
    shader.uniforms.uRoofs = roofs;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uTeam;\nuniform float uRoofs;')
      .replace('#include <map_fragment>', TEAM)
      .replace('#include <alphamap_fragment>', '');
  };
  material.customProgramCacheKey = () => 'building';
  material.addEventListener('dispose', () => [map, mask].forEach((t) => t.dispose()));
  return material;
}

/** O formă ca obiect de desenat; umbra se face cu varianta ei simplă. */
export function meshOf(shape: Shape, material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(shape.attributes)) geometry.setAttribute(name, a);
  geometry.setIndex(shape.lods[0]);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  simpleShadow(mesh, shape);
  return mesh;
}

export function simpleShadow(mesh: THREE.Mesh, { lods }: Shape): void {
  mesh.onBeforeShadow = () => {
    mesh.geometry.index = lods[1];
  };
  mesh.onAfterShadow = () => {
    mesh.geometry.index = lods[0];
  };
}

/** O bucată de zid: mijlocul ei e la unghiul `angle` (din simulare) și distanța `radius` de castel. */
export interface WallPiece {
  angle: number;
  radius: number;
  length: number;
}

/** Tot zidul unei cetăți, din bucăți puse cap la cap, ca o singură formă. */
export function wallShape({ shapes: { wall }, wallLength }: BuildingModels, pieces: WallPiece[]): Shape {
  const { position, normal, uv } = wall.attributes;
  const n = position.count;
  const pos = new Float32Array(n * 3 * pieces.length);
  const nor = new Float32Array(n * 3 * pieces.length);
  const tex = new Uint16Array(n * 2 * pieces.length);
  const m = new THREE.Matrix4();
  const flip = new THREE.Matrix3();
  const v = new THREE.Vector3();
  pieces.forEach((piece, k) => {
    // Bucățile se petrec puțin la capete: una din două e cu un fir mai înaltă, altfel fețele de sus ar pâlpâi acolo.
    const height = 1 + (k % 2) * 0.004;
    // Fața zidului (+Z în model) privește în afară.
    m.makeRotationY(Math.PI / 2 - piece.angle)
      .setPosition(Math.cos(piece.angle) * piece.radius, 0, Math.sin(piece.angle) * piece.radius)
      .scale(v.set(piece.length / wallLength, height, 1));
    flip.getNormalMatrix(m);
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(m).toArray(pos, (k * n + i) * 3);
      v.fromBufferAttribute(normal, i).applyNormalMatrix(flip).toArray(nor, (k * n + i) * 3);
    }
    tex.set(uv.array, k * n * 2);
  });
  const attributes = {
    position: new THREE.BufferAttribute(pos, 3),
    normal: new THREE.BufferAttribute(nor, 3),
    uv: new THREE.BufferAttribute(tex, 2, true),
  };
  const lods = wall.lods.map(({ array }) => {
    const all = new Uint32Array(array.length * pieces.length);
    pieces.forEach((_, k) => array.forEach((i, j) => (all[k * array.length + j] = i + k * n)));
    return new THREE.BufferAttribute(all, 1);
  });
  return { attributes, lods };
}
