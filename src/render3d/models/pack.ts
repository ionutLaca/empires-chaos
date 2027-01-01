import * as THREE from 'three';
import type { UnitKind } from '../../game/civs';

/**
 * Pachetele cu modele 3D: câte un fișier .pack pe imperiu (unitățile și clădirile lui) și unul pentru hartă (terenul și
 * copacii), făcute din modelele jocului 0 A.D. și din piesele noastre (vezi art/README.md).
 *
 * Un pachet e comprimat cu gzip și conține [lungimea antetului, u32][antetul JSON][fluxuri de octeți]. Într-un flux,
 * fiecare număr pe 16 biți e diferența față de vecinul dinainte (semnul e pe ultimul bit), iar octeții mici și cei mari
 * stau separat. Așa, toate cele patru imperii la un loc au sub 3 MB.
 */

/** `walk`: mersul obișnuit (soldații aleargă ușor, caii galopează); `trot`: trapul călăreților, când merg încet. */
export type Clip = 'idle' | 'walk' | 'trot' | 'attack' | 'death';
export type BuildingPart = 'castle' | 'tower' | 'barracks' | 'wall';

/** O formă: unde începe în pachet, cât de departe de origine ajunge, câte vârfuri are și câți indici are fiecare variantă. */
export interface ShapeInfo {
  at: number;
  size: number;
  verts: number;
  /** Prima variantă e cea completă, următoarele sunt mai simple. */
  index: number[];
  /** Valoarea care înseamnă 1 în coordonatele texturii (implicit 4095). */
  uv?: number;
  /** Doar la zid: cât de lungă e bucata. */
  length?: number;
  /** Doar la clădiri și soldați: cât loc ocupă pe sol (jumătate din lungime și din lățime). */
  foot?: [long: number, wide: number];
}

export interface SoldierInfo extends ShapeInfo {
  joints: number;
  frames: number;
  /** Cât de departe se mută oasele, cel mult. */
  move: number;
  /** Mărimea fiecărui os, dacă nu e 1 (caii din 0 A.D. sunt puțin măriți). */
  scale?: number[];
  /** Fiecare mișcare: primul cadru, câte cadre are, câte secunde ține. */
  clips: Partial<Record<Clip, [start: number, frames: number, seconds: number]>>;
  /** La ce înălțime e creștetul când stă pe loc (sulițele și steagurile pot fi mai sus). */
  top: number;
  /** Cât drum face la un ciclu al mersului (doi pași ai unui om, un galop al calului) și la unul al trapului. */
  stride: number;
  trot?: number;
  /** În ce moment al mișcării de atac cade lovitura sau pleacă săgeata (0 = la început, 1 = la sfârșit). */
  hit: number;
  foot: [long: number, wide: number];
}

export interface TreePart extends ShapeInfo {
  tex: string;
  /** De câte ori se repetă textura pe fiecare direcție. */
  repeat: [u: number, v: number];
}

interface Header {
  images: Record<string, [at: number, length: number]>;
  soldiers: Partial<Record<UnitKind, SoldierInfo>>;
  buildings: Partial<Record<BuildingPart, ShapeInfo>>;
  trees?: Record<string, TreePart[]>;
}

/** O formă gata de desenat: atributele vârfurilor și câte o listă de indici pentru fiecare variantă. */
export interface Shape {
  attributes: Record<string, THREE.BufferAttribute>;
  lods: THREE.BufferAttribute[];
}

/** Valoarea întreagă care înseamnă 1 în pachet: la poziții, normale, greutățile oaselor și mutările lor. */
const POS = 8191;
const NORMAL = 31;
const WEIGHT = 32;
const MOVE = 4095;

export class Pack {
  readonly head: Header;
  private readonly data: Uint8Array<ArrayBuffer>;

  constructor(raw: ArrayBuffer) {
    const n = new DataView(raw).getUint32(0, true);
    this.head = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, n))) as Header;
    this.data = new Uint8Array(raw, 4 + n);
  }

  /** `count` numere cu semn, de la octetul `at`: întâi octeții mici, apoi cei mari. */
  private numbers(at: number, count: number): Int16Array {
    const out = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      const z = this.data[at + i] | (this.data[at + count + i] << 8);
      out[i] = (z >>> 1) ^ -(z & 1);
    }
    return out;
  }

  /** Câte `comps` valori pentru fiecare dintre cele `n` vârfuri: adună diferențele, pe rând, la fiecare componentă. */
  private values(at: number, n: number, comps: number): Int16Array {
    const d = this.numbers(at, n * comps);
    const out = new Int16Array(n * comps);
    for (let c = 0; c < comps; c++) {
      let v = 0;
      for (let i = 0; i < n; i++) out[i * comps + c] = v += d[c * n + i];
    }
    return out;
  }

  /** Indicii unei variante: fiecare spune cu cât e sub următorul vârf nou (cel de după cel mai mare de până acum). */
  private indices(at: number, count: number): Uint16Array {
    const d = this.numbers(at, count);
    const out = new Uint16Array(count);
    let next = 0;
    for (let i = 0; i < count; i++) {
      const v = (out[i] = next - d[i]);
      if (v >= next) next = v + 1;
    }
    return out;
  }

  /** Citește o formă; `bones`: are și oasele de care e prins fiecare vârf. `end` e primul octet de după ea. */
  private read(info: ShapeInfo, bones: boolean): Shape & { end: number } {
    const n = info.verts;
    let at = info.at;
    const next = (comps: number) => {
      const v = this.values(at, n, comps);
      at += n * comps * 2;
      return v;
    };
    const uvMax = info.uv ?? 4095;
    const position = Float32Array.from(next(3), (v) => (v / POS) * info.size);
    const normal = Int8Array.from(next(3), (v) => (v / NORMAL) * 127);
    // Unde fețele vecine se bat cap în cap (pe steagurile dacilor), normala a ieșit zero, iar locul s-ar desena negru.
    for (let i = 0; i < normal.length; i += 3) if (!normal[i] && !normal[i + 1] && !normal[i + 2]) normal[i + 1] = 127;
    const attributes: Shape['attributes'] = {
      position: new THREE.BufferAttribute(position, 3),
      normal: new THREE.BufferAttribute(normal, 3, true),
      uv: new THREE.BufferAttribute(Uint16Array.from(next(2), (v) => (v / uvMax) * 65535), 2, true),
    };
    if (bones) {
      attributes.aJoint = new THREE.BufferAttribute(Uint8Array.from(next(4)), 4);
      attributes.aWeight = new THREE.BufferAttribute(Uint8Array.from(next(4), (v) => (v / WEIGHT) * 255), 4, true);
    }
    const lods = info.index.map((count) => {
      const l = new THREE.BufferAttribute(this.indices(at, count), 1);
      at += count * 2;
      return l;
    });
    return { attributes, lods, end: at };
  }

  shape(info: ShapeInfo): Shape {
    return this.read(info, false);
  }

  /**
   * O unitate: forma ei și oasele. Oasele din toate cadrele stau într-o textură (un rând pe cadru; la fiecare os, un pixel
   * cu rotația și unul cu mutarea și mărimea), ca placa video să anime sute de unități dintr-un singur apel.
   */
  soldier(info: SoldierInfo): Shape & { bones: THREE.DataTexture } {
    const { end, ...shape } = this.read(info, true);
    const { joints, frames } = info;
    const total = joints * frames;
    // Fluxul: x, y, z, w ale rotației, apoi mutarea pe x, y, z; la fiecare, os cu os, cadru cu cadru.
    const d = this.numbers(end, total * 7);
    const v = new Int16Array(d.length);
    for (let row = 0; row < joints * 7; row++) {
      let sum = 0;
      for (let f = 0; f < frames; f++) v[row * frames + f] = sum += d[row * frames + f];
    }
    const half = THREE.DataUtils.toHalfFloat;
    const out = new Uint16Array(total * 8);
    const q = new THREE.Vector4();
    for (let j = 0; j < joints; j++) {
      for (let f = 0; f < frames; f++) {
        const value = (c: number) => v[(c * joints + j) * frames + f];
        q.set(value(0), value(1), value(2), value(3)).normalize();
        const move = [4, 5, 6].map((c) => (value(c) / MOVE) * info.move);
        out.set([q.x, q.y, q.z, q.w, ...move, info.scale?.[j] ?? 1].map(half), (f * joints + j) * 8);
      }
    }
    const bones = new THREE.DataTexture(out, joints * 2, frames, THREE.RGBAFormat, THREE.HalfFloatType);
    bones.needsUpdate = true;
    return { ...shape, bones };
  }

  /** O imagine din pachet, ca textură; `color`: are culori (nu e o mască). */
  async texture(name: string, color: boolean): Promise<THREE.Texture> {
    const [at, length] = this.head.images[name];
    const blob = new Blob([this.data.subarray(at, at + length)], { type: 'image/webp' });
    const texture = new THREE.Texture(await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
    // Coordonatele din pachet cresc de sus în jos, ca rândurile imaginii.
    texture.flipY = false;
    if (color) texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }
}

/** Desface un pachet descărcat. Browserele fără DecompressionStream (dinainte de 2023) rămân la formele simple. */
export async function readPack(res: Response): Promise<Pack> {
  if (!res.ok || !res.body) throw new Error(`${res.url}: ${res.status}`);
  const raw = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return new Pack(raw);
}
