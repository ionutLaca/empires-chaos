import * as THREE from 'three';
import type { UnitKind } from '../../game/civs';
import type { Eye } from './eye';
import type { Clip, Pack, SoldierInfo } from './pack';

/** Cel mult atâtea unități de același fel pe hartă (mai mulți jucători pot avea același imperiu). */
const MAX = 1500;
/** Sub aceste distanțe ale camerei (până la sol) se desenează modelul complet, respectiv cel mediu; mai sus, cel simplu. */
const NEAR = 330;
const MIDDLE = 800;

/** O unitate citită din pachet: forma, oasele și texturile. */
export interface SoldierModel {
  kind: UnitKind;
  info: SoldierInfo;
  shape: ReturnType<Pack['soldier']>;
  map: THREE.Texture;
  /** Unde textura e alb în mască, rămân culorile istorice; unde e negru, intră culoarea echipei. */
  mask: THREE.Texture;
}

export async function readSoldier(pack: Pack, kind: UnitKind): Promise<SoldierModel> {
  const info = pack.head.soldiers[kind]!;
  const [map, mask] = await Promise.all([pack.texture(kind, true), pack.texture(`${kind}_m`, false)]);
  map.anisotropy = 4;
  return { kind, info, shape: pack.soldier(info), map, mask };
}

/**
 * Partea de shader care mișcă vârfurile după oase. `aAnim`: cadrul de acum, următorul și cât e trecut spre el. Rotațiile
 * se amestecă pe arc: altfel, brațele s-ar scurta la mijlocul unei mișcări iuți.
 */
const SKIN = `
uniform highp sampler2D uBones;
attribute vec4 aJoint;
attribute vec4 aWeight;
attribute vec3 aAnim;
vec3 turned(vec4 q, vec3 v) { return v + 2. * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void follow(float joint, float weight, vec3 p, vec3 n, inout vec3 outP, inout vec3 outN) {
  if (weight == 0.) return;
  ivec2 at = ivec2(int(joint) * 2, int(aAnim.x));
  vec4 q = texelFetch(uBones, at, 0);
  vec4 t = texelFetch(uBones, at + ivec2(1, 0), 0);
  if (aAnim.z > 0.) {
    at.y = int(aAnim.y);
    vec4 q2 = texelFetch(uBones, at, 0);
    q = normalize(mix(q, dot(q, q2) < 0. ? -q2 : q2, aAnim.z));
    t = mix(t, texelFetch(uBones, at + ivec2(1, 0), 0), aAnim.z);
  }
  outP += weight * (turned(q, p) * t.w + t.xyz);
  outN += weight * turned(q, n);
}
void pose(vec3 p, vec3 n, out vec3 outP, out vec3 outN) {
  outP = outN = vec3(0.);
  follow(aJoint.x, aWeight.x, p, n, outP, outN);
  follow(aJoint.y, aWeight.y, p, n, outP, outN);
  follow(aJoint.z, aWeight.z, p, n, outP, outN);
  follow(aJoint.w, aWeight.w, p, n, outP, outN);
}
`;

/**
 * Culoarea echipei, acolo unde o cere masca, apoi (de sus) peste tot modelul. O culoare deschisă bate atunci mult mai
 * tare, altfel galbenul egiptenilor s-ar pierde pe drumul de pământ. `vColor` e culoarea instanței.
 */
const TEAM = `
vec3 cloth = texture2D(map, vMapUv).rgb;
float light = dot(vColor.rgb, vec3(.21, .72, .07));
float team = clamp((1. - texture2D(alphaMap, vAlphaMapUv).g) / .75, 0., 1.);
diffuseColor.rgb *= cloth * mix(vec3(1.), vColor.rgb * 1.5, team);
diffuseColor.rgb = mix(diffuseColor.rgb, vColor.rgb * (.55 + 1.6 * dot(cloth, vec3(.33)) + 9. * light * light), uTint);
`;

/** Face un material să urmeze oasele. Fără `tint`, e materialul umbrei: contează doar forma. */
function withSkin(material: THREE.Material, bones: THREE.DataTexture, tint: { value: number } | null): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBones = { value: bones };
    const posed = 'vec3 transformed, posedNormal;\npose(position, normal, transformed, posedNormal);';
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${SKIN}`);
    if (!tint) {
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', posed);
      return;
    }
    shader.uniforms.uTint = tint;
    shader.vertexShader = shader.vertexShader
      .replace('#include <beginnormal_vertex>', `${posed}\nvec3 objectNormal = posedNormal;`)
      .replace('#include <begin_vertex>', '');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTint;')
      .replace('#include <map_fragment>', TEAM)
      .replace('#include <alphamap_fragment>', '')
      .replace('#include <color_fragment>', '');
  };
  material.customProgramCacheKey = () => (tint ? 'soldier' : 'soldier-shadow');
}

/** Toate unitățile de același fel (de exemplu legionarii), desenate dintr-un singur apel. */
export class Soldiers {
  readonly mesh: THREE.InstancedMesh;
  private readonly anim: THREE.InstancedBufferAttribute;
  /** Cele din cadru stau primele; după ele, cele din afara lui, care contează doar pentru umbre. */
  private seen = 0;
  private unseen = 0;
  private readonly hidden = { matrix: new Float32Array(MAX * 16), color: new Float32Array(MAX * 3), anim: new Float32Array(MAX * 3) };
  private readonly at = new THREE.Vector3();
  private readonly ball = new THREE.Sphere();

  constructor(
    readonly model: SoldierModel,
    private readonly eye: Eye,
  ) {
    const { shape, map, mask } = model;
    const geometry = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(shape.attributes)) geometry.setAttribute(name, a);
    this.anim = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    geometry.setAttribute('aAnim', this.anim);
    geometry.setIndex(shape.lods[0]);

    const material = new THREE.MeshLambertMaterial({ map, alphaMap: mask });
    withSkin(material, shape.bones, eye.tint);
    const mesh = (this.mesh = new THREE.InstancedMesh(geometry, material, MAX));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, new THREE.Color(0xffffff));
    mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    mesh.customDepthMaterial = new THREE.MeshDepthMaterial();
    withSkin(mesh.customDepthMaterial, shape.bones, null);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    // Umbra se face cu varianta cea mai simplă, dar pentru toate unitățile, și cele din afara cadrului.
    let near: THREE.BufferAttribute | null = null;
    mesh.onBeforeShadow = () => {
      near = geometry.index;
      geometry.index = shape.lods[2];
      mesh.count = this.seen + this.unseen;
    };
    mesh.onAfterShadow = () => {
      geometry.index = near;
      mesh.count = this.seen;
    };
  }

  /** Începe un cadru nou, fără nicio unitate. */
  begin(): void {
    this.seen = this.unseen = 0;
    const { distance } = this.eye;
    this.mesh.geometry.setIndex(this.model.shape.lods[distance < NEAR ? 0 : distance < MIDDLE ? 1 : 2]);
  }

  /** Cât ține o mișcare (secunde); cine nu are mișcarea cerută stă pe loc. */
  seconds(clip: Clip): number {
    return (this.model.info.clips[clip] ?? this.model.info.clips.idle!)[2];
  }

  /**
   * Cadrele dintre care se amestecă poza de acum (x = primul, y = al doilea, z = cât din al doilea).
   * `phase`: cât din mișcare a trecut (1 = o dată toată). Moartea nu se repetă, restul da.
   */
  pose(clip: Clip, phase: number, out: THREE.Vector3): THREE.Vector3 {
    const { clips } = this.model.info;
    const [start, frames] = clips[clip] ?? clips.idle!;
    const loop = clip !== 'death';
    const f = loop ? THREE.MathUtils.euclideanModulo(phase, 1) * frames : Math.min(1, phase) * (frames - 1);
    const now = Math.min(Math.floor(f), frames - 1);
    // De departe, trecerea lină dintre cadre nu se vede: o sărim (jumătate din munca plăcii video la vârfuri).
    const between = this.eye.distance < MIDDLE ? f - now : 0;
    return out.set(start + now, start + (loop ? (now + 1) % frames : Math.min(now + 1, frames - 1)), between);
  }

  add(matrix: THREE.Matrix4, color: THREE.Color, pose: THREE.Vector3): void {
    if (this.seen + this.unseen >= MAX) return;
    this.at.setFromMatrixPosition(matrix);
    const inView = this.eye.frustum.intersectsSphere(this.ball.set(this.at, this.model.info.size * matrix.getMaxScaleOnAxis()));
    const i = inView ? this.seen++ : this.unseen++;
    const out = inView ? this.live : this.hidden;
    matrix.toArray(out.matrix, i * 16);
    color.toArray(out.color, i * 3);
    pose.toArray(out.anim, i * 3);
  }

  private get live(): Record<'matrix' | 'color' | 'anim', THREE.TypedArray> {
    return { matrix: this.mesh.instanceMatrix.array, color: this.mesh.instanceColor!.array, anim: this.anim.array };
  }

  /** Trimite plăcii video unitățile adunate în cadrul acesta. */
  end(): void {
    const { seen, unseen, mesh, hidden } = this;
    const send = (a: THREE.InstancedBufferAttribute, rest: Float32Array, k: number) => {
      a.array.set(rest.subarray(0, unseen * k), seen * k);
      a.clearUpdateRanges();
      a.addUpdateRange(0, (seen + unseen) * k);
      a.needsUpdate = true;
    };
    mesh.count = seen;
    mesh.visible = seen + unseen > 0;
    send(mesh.instanceMatrix, hidden.matrix, 16);
    send(mesh.instanceColor!, hidden.color, 3);
    send(this.anim, hidden.anim, 3);
  }

  dispose(): void {
    const { map, mask, shape } = this.model;
    for (const t of [map, mask, shape.bones]) t.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.customDepthMaterial?.dispose();
    this.mesh.dispose();
  }
}
