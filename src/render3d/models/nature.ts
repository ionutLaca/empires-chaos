import * as THREE from 'three';
import { WORLD_SIZE } from '../../game/config';
import { fadeIntoForest } from '../materials';
import type { Eye } from './eye';
import type { Pack, Shape } from './pack';

/** Cât de fin e desenată marginea drumurilor (pixeli pe toată harta). */
const PATH_MAP = 512;

/** Ce are pachetul hărții: texturile solului și copacii. */
export interface NatureModels {
  grass: THREE.Texture;
  mud: THREE.Texture;
  dirt: THREE.Texture;
  trees: TreeModel[];
}

/** Un copac: trunchiul și coroana, fiecare cu textura ei. */
export type TreeModel = { shape: Shape; map: THREE.Texture }[];

/** Copacii de pe hartă: fagul și stejarul. */
const TREES = ['beech', 'oak'];

export async function readNature(pack: Pack): Promise<NatureModels> {
  const repeated = async (name: string) => {
    const t = await pack.texture(name, true);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  const [grass, mud, dirt] = await Promise.all(['grass', 'mud', 'dirt'].map(repeated));
  for (const t of [grass, mud, dirt]) t.anisotropy = 8;
  const trees = await Promise.all(
    TREES.map((name) =>
      Promise.all(
        pack.head.trees![name].map(async (info) => {
          const map = await repeated(info.tex);
          map.repeat.set(...info.repeat);
          return { shape: pack.shape(info), map };
        }),
      ),
    ),
  );
  return { grass, mud, dirt, trees };
}

/**
 * Solul cu iarbă și pământ bătătorit, cu margini neregulate în loc de benzi drepte. `offPath(x, y)`: cât de departe de
 * drum e un punct din simulare (negativ = pe drum).
 */
export function groundMaterial({ grass, mud, dirt }: NatureModels, offPath: (x: number, y: number) => number): THREE.MeshLambertMaterial {
  const data = new Uint8Array(PATH_MAP * PATH_MAP);
  for (let j = 0; j < PATH_MAP; j++) {
    for (let i = 0; i < PATH_MAP; i++) {
      const at = (k: number) => ((k + 0.5) / PATH_MAP) * WORLD_SIZE;
      data[j * PATH_MAP + i] = THREE.MathUtils.clamp(128 - offPath(at(i), at(j)) * 6, 0, 255);
    }
  }
  const path = new THREE.DataTexture(data, PATH_MAP, PATH_MAP, THREE.RedFormat);
  path.magFilter = path.minFilter = THREE.LinearFilter;
  path.needsUpdate = true;

  const material = new THREE.MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uGrass: { value: grass }, uMud: { value: mud }, uDirt: { value: dirt }, uPath: { value: path } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz;');
    // Aceleași texturi, întinse mult, dau pete mari: iarba nu mai pare un covor repetat.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGround;\nuniform sampler2D uGrass, uMud, uDirt, uPath;')
      .replace(
        '#include <color_fragment>',
        `vec3 grass = texture2D(uGrass, vGround / 150.).rgb;
        vec3 mud = texture2D(uMud, vGround / 130.).rgb;
        vec3 dirt = texture2D(uDirt, vGround / 110.).rgb;
        float patches = texture2D(uMud, vGround / 700.).g + texture2D(uGrass, vGround / 310.).g;
        float path = texture2D(uPath, vGround / ${WORLD_SIZE}. + .5).r + (mud.r - .22) * .55 + (patches - .28) * .35;
        vec3 field = mix(grass * vec3(.80, 1.12, .78) * (.75 + 1.6 * patches), mud * vec3(.95, .92, .85), smoothstep(.30, .46, path));
        diffuseColor.rgb = mix(field, dirt * vec3(.60, .56, .50), smoothstep(.46, .60, path));`,
      );
  };
  material.addEventListener('dispose', () => [grass, mud, dirt, path].forEach((t) => t.dispose()));
  return fadeIntoForest(material);
}

/** Aceiași copaci în multe locuri: se desenează doar cei din cadru, dar umbră (dacă e cazul) fac toți. */
export class Grove {
  readonly group = new THREE.Group();
  private readonly spheres: THREE.Sphere[];
  private readonly meshes: THREE.InstancedMesh[];
  private readonly stop: () => void;
  private seen = 0;

  constructor(
    tree: TreeModel,
    private readonly places: THREE.Matrix4[],
    private readonly tints: THREE.Color[],
    private readonly eye: Eye,
    shadows: boolean,
  ) {
    const box = new THREE.Box3();
    this.meshes = tree.map(({ shape, map }) => {
      const geometry = new THREE.BufferGeometry();
      for (const [name, a] of Object.entries(shape.attributes)) geometry.setAttribute(name, a);
      geometry.setIndex(shape.lods[0]);
      geometry.computeBoundingBox();
      box.union(geometry.boundingBox!);
      const material = fadeIntoForest(new THREE.MeshLambertMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.4 }));
      const mesh = new THREE.InstancedMesh(geometry, material, places.length);
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.onBeforeShadow = () => {
        mesh.count = this.places.length;
        geometry.index = shape.lods[1];
      };
      mesh.onAfterShadow = () => {
        mesh.count = this.seen;
        geometry.index = shape.lods[0];
      };
      this.group.add(mesh);
      return mesh;
    });
    const ball = box.getBoundingSphere(new THREE.Sphere());
    this.spheres = places.map((m) => ball.clone().applyMatrix4(m));
    this.stop = eye.onMove(() => this.sort());
  }

  dispose(): void {
    this.stop();
    for (const mesh of this.meshes) {
      const material = mesh.material as THREE.MeshLambertMaterial;
      material.map!.dispose();
      material.dispose();
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }

  /** Pune copacii din cadru primii. */
  private sort(): void {
    const seen: number[] = [];
    const rest: number[] = [];
    this.spheres.forEach((s, i) => (this.eye.frustum.intersectsSphere(s) ? seen : rest).push(i));
    this.seen = seen.length;
    const order = [...seen, ...rest];
    for (const mesh of this.meshes) {
      order.forEach((i, k) => {
        mesh.setMatrixAt(k, this.places[i]);
        mesh.setColorAt(k, this.tints[i]);
      });
      mesh.count = this.seen;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }
}
