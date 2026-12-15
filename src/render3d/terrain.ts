import * as THREE from 'three';
import { BASE, LANE_WIDTH, PLAZA_RADIUS, WORLD_SIZE } from '../game/config';
import { CASTLE_POS, CENTER, LANE_EDGES, NODES } from '../game/map';
import { Rng } from '../game/rng';
import { HALF, wx, wz } from './coords';
import { merge, paint, place } from './materials';

const COLORS = {
  grass: 0x5a8a3c,
  grassDark: 0x47722f,
  hills: 0x3f6a2c,
  hillsTop: 0x6b7a4a,
  lane: 0xc2a36d,
  laneEdge: 0x9c7f52,
  trunk: 0x6b4a2b,
  rock: 0x8a8a80,
};

const PLAZA_R = PLAZA_RADIUS;
/** Cât se întinde terenul dincolo de marginea hărții (dealuri decorative). */
const OUTSIDE = 420;

/** Zgomot simplu și determinist, pentru variații de culoare și înălțime. */
function noise(x: number, z: number): number {
  return (
    Math.sin(x * 0.011 + z * 0.007) * 0.5 +
    Math.sin(x * 0.023 - z * 0.019 + 1.3) * 0.3 +
    Math.sin(x * 0.051 + z * 0.043 + 4.1) * 0.2
  );
}

/** Înălțimea solului: plat în interiorul hărții, dealuri în afara ei. */
export function groundHeight(x: number, z: number): number {
  const out = Math.max(Math.abs(x), Math.abs(z)) - (HALF + 10);
  if (out <= 0) return 0;
  const t = Math.min(1, out / 220);
  return t * t * (3 - 2 * t) * (70 + noise(x * 2, z * 2) * 40) + Math.max(0, out - 220) * 0.15;
}

/** Distanța până la cel mai apropiat culoar (în coordonatele simulării). */
function laneDistance(x: number, y: number): number {
  let best = Math.hypot(x - CENTER.x, y - CENTER.y) - PLAZA_R;
  for (const [a, b] of LANE_EDGES) {
    const A = NODES[a];
    const B = NODES[b];
    const abx = B.x - A.x;
    const aby = B.y - A.y;
    const t = Math.max(0, Math.min(1, ((x - A.x) * abx + (y - A.y) * aby) / (abx * abx + aby * aby)));
    best = Math.min(best, Math.hypot(x - (A.x + abx * t), y - (A.y + aby * t)) - LANE_WIDTH / 2);
  }
  return best;
}

function nearCastle(x: number, y: number, margin: number): boolean {
  return CASTLE_POS.some((n) => Math.hypot(x - n.x, y - n.y) < BASE.groundRadius + margin);
}

export function buildTerrain(): THREE.Group {
  const group = new THREE.Group();
  group.add(buildGround(), buildLanes(), buildTrees(), buildRocks());
  return group;
}

function buildGround(): THREE.Mesh {
  const size = WORLD_SIZE + OUTSIDE * 2;
  const geo = new THREE.PlaneGeometry(size, size, 160, 160);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const grass = new THREE.Color(COLORS.grass);
  const grassDark = new THREE.Color(COLORS.grassDark);
  const hills = new THREE.Color(COLORS.hills);
  const hillsTop = new THREE.Color(COLORS.hillsTop);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = groundHeight(x, z);
    pos.setY(i, h);
    c.copy(grass).lerp(grassDark, (noise(x, z) + 1) / 2);
    if (h > 0) c.lerp(hills, Math.min(1, h / 40)).lerp(hillsTop, Math.min(1, Math.max(0, (h - 80) / 80)));
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.receiveShadow = true;
  return mesh;
}

function buildLanes(): THREE.Group {
  const layers: [number, number, number][] = [
    // [lățime, culoare, înălțime]
    [LANE_WIDTH + 12, COLORS.laneEdge, 0.3],
    [LANE_WIDTH, COLORS.lane, 0.6],
  ];
  const group = new THREE.Group();
  layers.forEach(([width, color, y], i) => {
    const parts: THREE.BufferGeometry[] = [];
    for (const [a, b] of LANE_EDGES) {
      const A = NODES[a];
      const B = NODES[b];
      const len = Math.hypot(B.x - A.x, B.y - A.y);
      const strip = new THREE.PlaneGeometry(len, width);
      strip.rotateX(-Math.PI / 2);
      strip.rotateY(-Math.atan2(B.y - A.y, B.x - A.x));
      strip.translate(wx((A.x + B.x) / 2), y, wz((A.y + B.y) / 2));
      parts.push(strip);
    }
    for (const n of NODES) parts.push(place(new THREE.CircleGeometry(width / 2, 32), wx(n.x), y, wz(n.y), -Math.PI / 2));
    const plazaR = i === 0 ? PLAZA_R + 8 : PLAZA_R;
    parts.push(place(new THREE.CircleGeometry(plazaR, 48), wx(CENTER.x), y + 0.05, wz(CENTER.y), -Math.PI / 2));
    // terenul bătătorit din jurul fiecărei cetăți
    const baseR = i === 0 ? BASE.groundRadius + 8 : BASE.groundRadius;
    for (const c of CASTLE_POS) parts.push(place(new THREE.CircleGeometry(baseR, 64), wx(c.x), y + 0.05, wz(c.y), -Math.PI / 2));
    const mesh = new THREE.Mesh(
      merge(parts.map((p) => p.toNonIndexed())),
      new THREE.MeshLambertMaterial({ color, polygonOffset: true, polygonOffsetFactor: -1 - i, polygonOffsetUnits: -1 - i }),
    );
    mesh.receiveShadow = true;
    group.add(mesh);
  });
  return group;
}

/** Pozițiile decorului: nu pe culoare și nu lângă castele. */
function decorPositions(count: number, seed: number, clearance: number): { x: number; z: number; s: number; r: number }[] {
  const rng = new Rng(seed);
  const out: { x: number; z: number; s: number; r: number }[] = [];
  const extent = HALF + OUTSIDE - 40;
  for (let i = 0; i < count; i++) {
    const x = rng.range(-extent, extent);
    const z = rng.range(-extent, extent);
    const sx = x + HALF;
    const sy = z + HALF;
    const s = rng.range(0.75, 1.45);
    const r = rng.range(0, Math.PI * 2);
    if (laneDistance(sx, sy) < clearance || nearCastle(sx, sy, clearance + 30)) continue;
    out.push({ x, z, s, r });
  }
  return out;
}

function buildTrees(): THREE.Group {
  const spots = decorPositions(2600, 7, 30);
  // Copacii au cam 50-80 de unități (6-10 m), adică de 3-5 ori cât un om.
  const trunkGeo = new THREE.CylinderGeometry(2.4, 3.3, 14, 6).translate(0, 7, 0);
  const foliageGeo = merge([
    paint(new THREE.ConeGeometry(15, 27, 7).translate(0, 23, 0), 0xffffff),
    paint(new THREE.ConeGeometry(11, 21, 7).translate(0, 35, 0), 0xe8ffe8),
  ]);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: COLORS.trunk }), spots.length);
  const foliage = new THREE.InstancedMesh(foliageGeo, new THREE.MeshLambertMaterial({ vertexColors: true }), spots.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const c = new THREE.Color();
  const greens = [0x2f5a26, 0x3a6b2c, 0x2a4f22, 0x46783a];
  spots.forEach((p, i) => {
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.r);
    m.compose(new THREE.Vector3(p.x, groundHeight(p.x, p.z) - 0.5, p.z), q, new THREE.Vector3(p.s, p.s, p.s));
    trunks.setMatrixAt(i, m);
    foliage.setMatrixAt(i, m);
    foliage.setColorAt(i, c.setHex(greens[i % greens.length]));
  });
  for (const mesh of [trunks, foliage]) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
  const group = new THREE.Group();
  group.add(trunks, foliage);
  return group;
}

function buildRocks(): THREE.InstancedMesh {
  const spots = decorPositions(380, 11, 14);
  const rocks = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(5, 0),
    new THREE.MeshLambertMaterial({ color: COLORS.rock, flatShading: true }),
    spots.length,
  );
  const m = new THREE.Matrix4();
  const e = new THREE.Euler();
  spots.forEach((p, i) => {
    e.set(p.r, p.r * 2, 0);
    m.compose(
      new THREE.Vector3(p.x, groundHeight(p.x, p.z) + 1, p.z),
      new THREE.Quaternion().setFromEuler(e),
      new THREE.Vector3(p.s * 1.3, p.s * 0.7, p.s),
    );
    rocks.setMatrixAt(i, m);
  });
  rocks.castShadow = true;
  rocks.receiveShadow = true;
  return rocks;
}
