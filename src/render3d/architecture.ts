import * as THREE from 'three';
import type { CivId } from '../game/civs';
import { paint, place } from './materials';

// Cum arată clădirile fiecărui imperiu: castelul, turnurile porților, barăcile și zidul. Sunt făcute din piese simple
// (cutii, trunchiuri de piramidă, stâlpi), după clădiri adevărate ale vremii, scrise la fiecare imperiu.
// Funcțiile întorc piese gata colorate, cu baza la y = 0 și cu fața spre +X (spre culoar, de unde vin inamicii).
// `team` e culoarea jucătorului: ea colorează steagurile și, amestecată cu culoarea materialului, acoperișurile.

type Part = THREE.BufferGeometry;
type Point = [x: number, y: number, z: number];

export interface Architecture {
  /** Castelul, desenat pentru o rază de 50 (CASTLE.radius). */
  castle(team: number): Part[];
  /** Un turn al porții, desenat pentru o rază de 15 (TOWER.radius). */
  tower(team: number): Part[];
  /** Baraca, desenată pentru o rază de 26 (BARRACKS.radius). */
  barracks(team: number): Part[];
  /** O bucată din zidul cetății: `len` e lungimea ei (pe z), `i` al câtelea segment e; +X e spre în afară. */
  wall(len: number, i: number): Part[];
  /** Stâlpul din capătul zidului, la marginea unei porți. */
  gatePost(team: number): Part[];
  /** Culorile ruinelor rămase după o clădire distrusă. */
  rubble: [number, number];
}

const WOOD = 0x6b4a2b;
const WOOD_DARK = 0x4a321c;
const DARK = 0x2b2620;
const GOLD = 0xe0ad3c;
const SIDES = [-1, 1] as const;

// ---------------------------------------------------------------- piese

/** Cutie cu baza la înălțimea y. */
const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0): Part =>
  paint(place(new THREE.BoxGeometry(w, h, d), x, y + h / 2, z, 0, ry), color);

/** Stâlp rotund cu baza la y; `top` e raza de sus. */
const post = (r: number, h: number, x: number, y: number, z: number, color: number, top = r, sides = 8): Part =>
  paint(new THREE.CylinderGeometry(top, r, h, sides).translate(x, y + h / 2, z), color);

/** Mută fiecare vârf al unei geometrii (pereți înclinați, coame curbate). */
function bend(geo: Part, color: number, move: (v: THREE.Vector3) => void): Part {
  const pos = geo.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    move(v.fromBufferAttribute(pos, i));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return paint(geo, color);
}

/**
 * Trunchi de piramidă cu baza w × d la înălțimea y și partea de sus topW × topD.
 * Cu topW = 0 e un acoperiș în două ape (creasta pe z), cu ambele mici e unul în patru ape.
 */
const taper = (w: number, h: number, d: number, topW: number, topD: number, x: number, y: number, z: number, color: number): Part =>
  bend(new THREE.BoxGeometry(w, h, d), color, (v) => {
    if (v.y > 0) v.set((Math.sign(v.x) * topW) / 2, v.y, (Math.sign(v.z) * topD) / 2);
  }).translate(x, y + h / 2, z);

/** Trunchi ascuțit la vârf, pentru palisade. Capetele n-au capac: cel de jos e în pământ. */
const stake = (r: number, h: number, x: number, y: number, z: number, color: number): Part =>
  bend(new THREE.CylinderGeometry(0.1, r, h, 6, 2, true), color, (v) => {
    // Inelul din mijloc urcă aproape de vârf și se lățește: până acolo trunchiul e drept.
    if (Math.abs(v.y) < 0.01) v.multiplyScalar(r / Math.hypot(v.x, v.z)).setY(h / 2 - r * 2.2);
  }).translate(x, y + h / 2, z);

/** Grindă între două puncte. */
function beam(a: Point, b: Point, thick: number, color: number): Part {
  const from = new THREE.Vector3(...a);
  const along = new THREE.Vector3(...b).sub(from);
  const geo = new THREE.BoxGeometry(thick, along.length(), thick);
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.clone().normalize()));
  const mid = from.addScaledVector(along, 0.5);
  return paint(geo.translate(mid.x, mid.y, mid.z), color);
}

/** Întoarce și mută mai multe piese deodată. */
const turn = (parts: Part[], ry: number, x = 0, y = 0, z = 0): Part[] => parts.map((p) => place(p, x, y, z, 0, ry));

/** Aceleași piese pe toate cele patru laturi ale unei clădiri pătrate. */
const onFourSides = (side: () => Part[]): Part[] => [0, 1, 2, 3].flatMap((k) => turn(side(), (k * Math.PI) / 2));

/** `n` poziții egal depărtate, de la -half la +half. */
const spread = (n: number, half: number): number[] => Array.from({ length: n }, (_, i) => -half + (2 * half * i) / (n - 1));

const mix = (a: number, b: number, k: number): number => new THREE.Color(a).lerp(new THREE.Color(b), k).getHex();

/** Steag dreptunghiular pe un stâlp cu vârf auriu; pânza flutură spre +z. */
const flag = (x: number, y: number, z: number, h: number, w: number, team: number): Part[] => [
  post(0.7, h, x, y, z, WOOD_DARK, 0.7, 5),
  box(0.6, w * 0.6, w, x, y + h - w * 0.6 - 1, z + w / 2, team),
  post(1.2, 1.6, x, y + h, z, GOLD, 0.3, 5),
];

// ---------------------------------------------------------------- romani

/*
 * Castelul ca o principia (sediul din mijlocul unui castru): portic cu fronton, bazilică și, în spate, un turn cu
 * acvila legiunii. Turnurile sunt cele de pază de pe limes: pătrate și văruite, ca să se vadă de departe, cu galerie de
 * lemn (ca pe Columna lui Traian) și acoperiș de țiglă. Baraca e joasă, văruită, cu soclu roșu și portic în față.
 */
const ROMAN = { stone: 0xc4b89f, stoneDark: 0x9b907d, brick: 0xa8573b, plaster: 0xede5d2, socle: 0x963a2a, tile: 0xb4552f };

/** Acoperiș de țiglă în două ape, cu creasta pe z și olanele coborând pe pante. */
function tiledRoof(w: number, h: number, d: number, x: number, y: number, z: number, team: number, ribs: number): Part[] {
  const color = mix(ROMAN.tile, team, 0.55);
  const rib = mix(color, 0x000000, 0.25);
  return [
    taper(w, h, d, 0, d, x, y, z, color),
    ...spread(ribs, d / 2 - 0.6).flatMap((dz) => SIDES.map((s) => beam([x, y + h, z + dz], [x + (s * w) / 2, y, z + dz], 0.9, rib))),
    box(1.8, 1.4, d + 0.8, x, y + h - 0.7, z, rib),
  ];
}

/** Stindard roman (vexillum): pânza atârnă de o traversă. */
const vexillum = (x: number, z: number, h: number, w: number, team: number, y = 0): Part[] => [
  post(0.7, h, x, y, z, WOOD_DARK, 0.7, 5),
  box(1, 1, w + 2, x + 0.6, y + h - 4, z, GOLD),
  box(0.6, w * 1.1, w, x + 1, y + h - 4 - w * 1.1, z, team),
  taper(1.4, 3.5, 2.4, 0, 0, x, y + h, z, GOLD),
];

const ROMANS: Architecture = {
  castle: (team) => [
    box(92, 4, 84, 0, 0, 0, ROMAN.stoneDark),
    // bazilica: nava înaltă, cu ferestre sus, și două nave laterale mai joase
    box(64, 42, 34, -6, 4, 0, ROMAN.plaster),
    ...turn(tiledRoof(39, 13, 68, 0, 0, 0, team, 12), Math.PI / 2, -6, 46, 0),
    ...SIDES.flatMap((s) => [
      box(60, 22, 20, -6, 4, s * 27, ROMAN.plaster),
      box(60.6, 6, 20.6, -6, 4, s * 27, ROMAN.socle),
      ...spread(7, 26).flatMap((x) => [box(3, 6, 0.8, x - 6, 35, s * 17.2, DARK), box(3.4, 8, 0.8, x - 6, 13, s * 37.2, DARK)]),
      bend(new THREE.BoxGeometry(63, 2, 23), mix(ROMAN.tile, team, 0.55), (v) => (v.y -= s * v.z * 0.36)).translate(-6, 30.5, s * 27.5),
    ]),
    // porticul din față: trepte, șase coloane și frontonul
    ...[0, 1, 2].map((i) => box(4, 4 - i * 1.3, 46, 48 + i * 3, 0, 0, ROMAN.stone)),
    ...spread(6, 21).flatMap((z) => [post(2.3, 25, 38, 6, z, ROMAN.plaster, 1.9, 10), box(5.6, 2, 5.6, 38, 4, z, ROMAN.stone), box(5.2, 2, 5.2, 38, 31, z, ROMAN.stone)]),
    box(17, 5, 50, 33, 33, 0, ROMAN.stone),
    ...turn(tiledRoof(53, 13, 19, 0, 0, 0, team, 4), Math.PI / 2, 33, 38, 0),
    taper(1, 9.5, 42, 1, 0, 42.6, 38.4, 0, team),
    post(4, 1.4, 0, 0, 0, GOLD, 4, 16).rotateZ(Math.PI / 2).translate(43.4, 41.8, 0),
    box(1, 20, 9, 26.4, 4, 0, WOOD_DARK),
    // turnul din spate, în trei trepte, cu acvila
    box(32, 78, 32, -27, 4, 0, ROMAN.stone),
    ...[24, 50, 76].map((y) => box(33.4, 2.4, 33.4, -27, y, 0, ROMAN.brick)),
    box(37, 4, 37, -27, 82, 0, ROMAN.stoneDark),
    ...onFourSides(() => spread(5, 15.5).map((z) => box(3.4, 5, 4.4, 16.6, 0, z, ROMAN.stone))).map((p) => p.translate(-27, 86, 0)),
    box(23, 20, 23, -27, 86, 0, ROMAN.plaster),
    ...onFourSides(() => spread(3, 6.5).map((z) => box(0.8, 11, 3.6, 11.6, 0, z, DARK))).map((p) => p.translate(-27, 90, 0)),
    taper(30, 14, 30, 3, 3, -27, 106, 0, mix(ROMAN.tile, team, 0.55)),
    post(1.2, 6, -27, 120, 0, GOLD),
    taper(3, 7, 4, 4.4, 2, -27, 126, 0, GOLD),
    ...SIDES.map((s) => beam([-27, 129, s * 1], [-27.5, 134, s * 9], 2, GOLD)),
    ...SIDES.flatMap((s) => vexillum(46, s * 30, 44, 12, team)),
  ],
  tower: (team) => [
    box(30, 3, 30, 0, 0, 0, ROMAN.stoneDark),
    taper(27, 42, 27, 24.5, 24.5, 0, 3, 0, ROMAN.plaster),
    box(27.4, 7, 27.4, 0, 3, 0, ROMAN.socle),
    ...onFourSides(() => [box(0.8, 7, 3, 13, 33, 0, DARK)]),
    box(0.8, 12, 7, 13.6, 3, 0, WOOD_DARK),
    // galeria de lemn, cu balustrada în X
    box(33, 2, 33, 0, 45, 0, WOOD),
    box(19, 14, 19, 0, 47, 0, ROMAN.plaster),
    ...onFourSides(() => [
      box(0.8, 9, 5, 9.6, 48, 0, DARK),
      box(1.2, 1.2, 32, 15.6, 52, 0, WOOD_DARK),
      ...[-10.4, 0, 10.4].flatMap((z) => SIDES.map((s) => beam([15.6, 47, z - s * 5], [15.6, 52, z + s * 5], 0.8, WOOD_DARK))),
      box(1.6, 14, 1.6, 15.4, 47, 15.4, WOOD_DARK),
    ]),
    taper(37, 13, 37, 2, 2, 0, 61, 0, mix(ROMAN.tile, team, 0.55)),
    ...[0, 1, 2, 3].map((k) => beam([0, 74.4, 0], [18.5 * Math.SQRT2 * Math.cos((k + 0.5) * (Math.PI / 2)), 61.4, 18.5 * Math.SQRT2 * Math.sin((k + 0.5) * (Math.PI / 2))], 1.4, mix(ROMAN.tile, team, 0.3))),
    taper(3, 5, 3, 0, 0, 0, 73.5, 0, GOLD),
  ],
  barracks: (team) => [
    box(36, 1.6, 50, 0, 0, 0, ROMAN.stone),
    box(20, 16, 44, -5, 1.6, 0, ROMAN.plaster),
    box(20.6, 5, 44.6, -5, 1.6, 0, ROMAN.socle),
    ...tiledRoof(25, 9, 48, -5, 17.6, 0, team, 13),
    // frontoanele de la capete, din zid
    ...SIDES.map((s) => taper(19, 7, 0.8, 0, 0.8, -5, 17.6, s * 23.9, ROMAN.plaster)),
    // porticul: coloane, streașina lui și ușile contuberniilor
    ...spread(7, 21).map((z) => post(1.2, 11.4, 13.5, 1.6, z, ROMAN.plaster, 1, 8)),
    box(2, 1.6, 46, 13.5, 13, 0, WOOD),
    bend(new THREE.BoxGeometry(12, 1.2, 48), mix(ROMAN.tile, team, 0.55), (v) => (v.y -= v.x * 0.3)).translate(10.4, 16.6, 0),
    ...spread(6, 17.5).map((z) => box(0.8, 9, 3.6, 5.2, 1.6, z, WOOD_DARK)),
    ...vexillum(16.5, -21, 34, 8, team),
  ],
  wall: (len, i) => [
    box(10, 34, len, 0, 0, 0, i % 5 === 0 ? ROMAN.stoneDark : ROMAN.stone),
    box(10.6, 1.8, len, 0, 11, 0, ROMAN.brick),
    box(10.6, 1.8, len, 0, 23, 0, ROMAN.brick),
    box(12.4, 1.6, len, 0, 32.4, 0, ROMAN.stoneDark),
    ...(i % 2 === 0 ? [box(3, 5.5, len * 0.72, 4.6, 34, 0, ROMAN.stone)] : []),
  ],
  gatePost: () => [
    box(20, 46, 20, 0, 0, 0, ROMAN.stone),
    ...[15, 31].map((y) => box(20.6, 1.8, 20.6, 0, y, 0, ROMAN.brick)),
    box(22.6, 2.4, 22.6, 0, 46, 0, ROMAN.stoneDark),
    ...onFourSides(() => [box(0.8, 6, 3, 10.1, 35, 0, DARK), ...[-9.4, -3.2, 3.2].map((z) => box(2.6, 4.6, 3.8, 9.8, 48.4, z, ROMAN.stone))]),
  ],
  rubble: [ROMAN.stoneDark, ROMAN.brick],
};

// ---------------------------------------------------------------- daci

/*
 * Castelul după cetățile din Munții Orăștiei: terasă cu zid din blocuri mari de calcar (murus dacicus, cu parapet de
 * lemn) și un turn-locuință ca la Costești-Cetățuie: jos calcar, deasupra cărămidă slab arsă, etaj cu galerie de lemn,
 * scară monumentală de calcar și acoperiș înalt. Pe terasă, „Soarele de andezit” de la Sarmizegetusa Regia.
 * Stindardul e draco: cap de lup din metal, cu coadă de pânză umflată de vânt.
 */
const DACIAN = { stone: 0xd6ccb6, stoneDark: 0xbfb59f, joint: 0x8f8672, brick: 0xb27a55, daub: 0xddc89d, roof: 0x6d5a46, andesite: 0x868b94, silver: 0xc3c7cc };

/** Zidărie din blocuri mari de calcar, fără mortar: rânduri cu rosturile decalate. */
function murus(w: number, h: number, d: number, x: number, y: number, z: number): Part[] {
  const rows = Math.max(1, Math.round(h / 6));
  const rowH = h / rows;
  /** Rosturile dintre blocurile unui rând, pe o latură de lungime `len`. */
  const joints = (len: number, i: number) => {
    const n = Math.max(2, Math.round(len / 11));
    return Array.from({ length: n - (i % 2) }, (_, k) => -len / 2 + ((k + (i % 2 ? 1 : 0.5)) * len) / n);
  };
  return Array.from({ length: rows }, (_, i) => i).flatMap((i) => {
    const [rw, rd, ry] = [w - i * 0.5, d - i * 0.5, y + i * rowH];
    return [
      box(rw, rowH, rd, x, ry, z, i % 2 ? DACIAN.stoneDark : DACIAN.stone),
      ...joints(d, i).map((dz) => box(rw + 0.3, rowH, 0.6, x, ry, z + dz, DACIAN.joint)),
      ...joints(w, i).map((dx) => box(0.6, rowH, rd + 0.3, x + dx, ry, z, DACIAN.joint)),
    ];
  });
}

/** Acoperiș înalt în patru ape, din straturi suprapuse; `ridge` e lungimea coamei (pe z). */
function layeredRoof(w: number, h: number, d: number, ridge: number, x: number, y: number, z: number, team: number, layers: number): Part[] {
  const color = mix(DACIAN.roof, team, 0.6);
  const at = (t: number) => [w + (1.5 - w) * t, d + (ridge - d) * t] as const;
  return Array.from({ length: layers }, (_, i) => {
    const [w0, d0] = at(i / layers);
    const [w1, d1] = at((i + 1) / layers);
    return taper(w0 + 1.8, h / layers, d0 + 1.8, w1, d1, x, y + (i * h) / layers, z, i % 2 ? mix(color, 0x000000, 0.18) : color);
  });
}

/** Pereții din lemn și lut ai unui etaj w × d: stâlpi, grindă de mijloc și contravântuiri. */
const timberFrame = (w: number, h: number, d: number, x: number, y: number, z: number): Part[] => [
  box(w, h, d, x, y, z, DACIAN.daub),
  ...SIDES.flatMap((s) => [
    ...spread(Math.round(d / 9) + 1, d / 2).map((dz) => box(1.6, h, 1.6, x + (s * w) / 2, y, z + dz, WOOD)),
    ...spread(Math.round(w / 9) + 1, w / 2).map((dx) => box(1.6, h, 1.6, x + dx, y, z + (s * d) / 2, WOOD)),
    box(1.2, 1.4, d, x + (s * w) / 2, y + h * 0.5, z, WOOD),
    box(w, 1.4, 1.2, x, y + h * 0.5, z + (s * d) / 2, WOOD),
  ]),
];

const draco = (x: number, y: number, z: number, h: number, team: number): Part[] => [
  post(0.8, h, x, y, z, WOOD_DARK, 0.8, 5),
  // capul de lup, cu botul deschis în vânt (spre -z)
  box(3.4, 3.6, 4.6, x, y + h - 1, z, DACIAN.silver),
  beam([x, y + h + 2.2, z - 1.5], [x, y + h + 3, z - 6.5], 1.6, DACIAN.silver),
  beam([x, y + h - 0.4, z - 1.5], [x, y + h - 1.6, z - 5.6], 1.3, DACIAN.silver),
  ...SIDES.map((s) => taper(1, 2.6, 1.4, 0, 0, x + s * 1.1, y + h + 2.4, z + 1.2, DACIAN.silver)),
  // coada de pânză
  beam([x, y + h + 0.8, z + 2], [x, y + h - 0.6, z + 9], 3.6, team),
  beam([x, y + h - 0.6, z + 8.4], [x, y + h + 1.2, z + 15], 2.7, team),
  beam([x, y + h + 1.2, z + 14.4], [x, y + h - 1.4, z + 21], 1.7, team),
];

const DACIANS: Architecture = {
  castle: (team) => [
    ...murus(88, 16, 84, -2, 0, 0),
    ...[0, 1, 2, 3].map((i) => box(4, 14 - i * 3.6, 20, 43.5 + i * 3.4, 0, 0, i % 2 ? DACIAN.stoneDark : DACIAN.stone)),
    // Soarele de andezit: discul cu zece raze
    post(10, 1.3, 30, 16, 0, DACIAN.andesite, 10, 24),
    post(2.6, 0.8, 30, 17.3, 0, DACIAN.stone, 2.6, 12),
    ...Array.from({ length: 10 }, (_, i) => (i / 10) * Math.PI * 2).map((a) =>
      beam([30 + Math.cos(a) * 3.4, 17.5, Math.sin(a) * 3.4], [30 + Math.cos(a) * 9.4, 17.5, Math.sin(a) * 9.4], 0.7, DACIAN.stone),
    ),
    // turnul-locuință
    ...murus(52, 18, 52, -16, 16, 0),
    box(48, 24, 48, -16, 34, 0, DACIAN.brick),
    ...onFourSides(() => [-12, 12].map((z) => box(0.8, 8, 5, 24.1, 43, z, DARK))).map((p) => p.translate(-16, 0, 0)),
    box(1, 15, 9, 10, 16, 0, WOOD_DARK),
    box(60, 2.4, 60, -16, 58, 0, WOOD),
    ...timberFrame(43, 17, 43, -16, 60.4, 0),
    ...onFourSides(() => [
      box(1.4, 1.6, 58, 28.6, 66, 0, WOOD_DARK),
      ...spread(7, 28.6).map((z) => box(1.6, z === -28.6 || z === 28.6 ? 17 : 6.5, 1.6, 28.6, 60.4, z, WOOD_DARK)),
      ...[-10, 0, 10].map((z) => box(0.8, 7, 4, 22, 64, z, DARK)),
    ]).map((p) => p.translate(-16, 0, 0)),
    ...layeredRoof(68, 40, 68, 9, -16, 77, 0, team, 5),
    ...draco(-16, 113, 0, 12, team),
    // două turnuri mici, la colțurile din față ale terasei
    ...SIDES.flatMap((s) => [
      ...murus(21, 21, 21, 28, 16, s * 29),
      box(25, 1.6, 25, 28, 37, s * 29, WOOD),
      ...timberFrame(18, 10, 18, 28, 38.6, s * 29),
      ...layeredRoof(29, 19, 29, 2, 28, 48.6, s * 29, team, 3),
      ...draco(44, 0, s * 15, 46, team),
    ]),
  ],
  tower: (team) => [
    ...murus(30, 16, 30, 0, 0, 0),
    box(27, 12, 27, 0, 16, 0, DACIAN.brick),
    box(0.8, 12, 7, 15.1, 0, 0, WOOD_DARK),
    box(33, 2, 33, 0, 28, 0, WOOD),
    ...timberFrame(22, 15, 22, 0, 30, 0),
    ...onFourSides(() => [
      box(1.8, 15, 1.8, 15.4, 30, 15.4, WOOD_DARK),
      box(1.3, 1.4, 31, 15.4, 35, 0, WOOD_DARK),
      ...[-7.6, 0, 7.6].map((z) => box(1.3, 5, 1.3, 15.4, 30, z, WOOD_DARK)),
      box(0.8, 6.5, 4.4, 11.5, 34, 0, DARK),
    ]),
    ...layeredRoof(38, 25, 38, 1.5, 0, 45, 0, team, 4),
    post(0.9, 6, 0, 69, 0, WOOD_DARK, 0.2, 5),
  ],
  barracks: (team) => [
    ...murus(34, 5.5, 50, -2, 0, 0),
    ...timberFrame(26, 12, 43, -3, 5.5, 0),
    ...layeredRoof(37, 21, 54, 27, -3, 17.5, 0, team, 4),
    // coama, cu capetele cioplite
    box(1.8, 1.6, 31, -3, 38, 0, WOOD_DARK),
    ...SIDES.map((s) => beam([-3, 38.4, s * 15], [-3, 42, s * 18], 1.6, WOOD_DARK)),
    // pridvorul din față, cu ușa
    box(0.8, 10, 7, 10.4, 5.5, 0, DARK),
    ...SIDES.map((s) => box(1.8, 13, 1.8, 20, 0, s * 6.6, WOOD_DARK)),
    ...turn([taper(18, 8, 17, 0, 17, 0, 0, 0, mix(DACIAN.roof, team, 0.6))], Math.PI / 2, 14, 13, 0),
    box(9, 4, 9, 18.5, 0, 0, DACIAN.stone),
    ...SIDES.flatMap((s) => [box(0.8, 5, 4, 10.4, 9, s * 13, DARK)]),
    ...draco(18.5, 0, -19, 36, team),
  ],
  wall: (len, i) => [
    // trei rânduri de blocuri, cu rosturile decalate
    ...[0, 1, 2].flatMap((row) => [
      box(11.6 - row * 0.5, 7, len, 0, row * 7, 0, (i + row) % 2 ? DACIAN.stone : DACIAN.stoneDark),
      box(11.9 - row * 0.5, 7, 0.6, 0, row * 7, row % 2 ? 0 : len / 2, DACIAN.joint),
    ]),
    box(7, 1.4, len, -2.2, 21, 0, WOOD),
    // parapet din pari ascuțiți
    ...[-1, 0, 1].map((k) => stake(len / 6, 12 + ((i + k + 1) % 2) * 1.3, 3.6, 21, (k * len) / 3, (i + k) % 2 ? WOOD : 0x7d5936)),
  ],
  gatePost: (team) => [
    ...murus(20, 28, 20, 0, 0, 0),
    box(23, 1.8, 23, 0, 28, 0, WOOD),
    ...timberFrame(16, 9, 16, 0, 29.8, 0),
    ...layeredRoof(26, 16, 26, 1.5, 0, 38.8, 0, team, 3),
  ],
  rubble: [DACIAN.stoneDark, WOOD],
};

// ---------------------------------------------------------------- egipteni

/*
 * Castelul ca un templu fortificat din Regatul Nou (Medinet Habu): doi piloni cu cornișă răsfrântă și catarge cu flamuri,
 * obeliscuri de granit roz și sala hipostilă în spate. Zidul e gros, din cărămidă nearsă tencuită, cu contraforturi și
 * creneluri rotunjite. Baraca e joasă, cu acoperiș-terasă și umbrar de pânză.
 */
const EGYPT = { lime: 0xeadbb6, shade: 0xc7ab78, brick: 0xb58a55, sand: 0xd8bc86, granite: 0xc48a76, blue: 0x2d6b8f, red: 0xa8432d };

/** Masiv cu pereții înclinați spre interior, brâu pictat și cornișă răsfrântă (cavetto), ca la porțile templelor. */
function pylon(w: number, h: number, d: number, lean: number, x: number, y: number, z: number, team: number): Part[] {
  const topW = w - lean * 2;
  const topD = d - lean * 2;
  return [
    taper(w, h, d, topW, topD, x, y, z, EGYPT.lime),
    box(topW + 1.6, 1.8, topD + 1.6, x, y + h - 0.6, z, team),
    taper(topW, 3.6, topD, topW + 4.6, topD + 4.6, x, y + h + 1.2, z, EGYPT.lime),
    box(topW + 2, 0.4, topD + 2, x, y + h + 4.8, z, EGYPT.shade),
  ];
}

/** Crenel rotunjit (o jumătate de disc) cu fața spre +X. */
const roundMerlon = (w: number, thick: number, x: number, y: number, z: number): Part =>
  paint(new THREE.CylinderGeometry(w / 2, w / 2, thick, 10, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).translate(x, y, z), EGYPT.lime);

/** Umbrar de pânză dungată, pe patru pari. */
const awning = (w: number, d: number, x: number, y: number, z: number, h: number, team: number): Part[] => [
  ...SIDES.flatMap((s) => SIDES.map((t) => post(0.6, h, x + (s * w) / 2, y, z + (t * d) / 2, WOOD, 0.6, 5))),
  taper(w + 3, 3, d + 3, w * 0.3, d * 0.6, x, y + h, z, team),
  ...spread(3, d * 0.34).map((dz) => taper(w + 3.4, 3.2, d * 0.1, w * 0.3 + 0.4, d * 0.06, x, y + h, z + dz, EGYPT.lime)),
];

/** Discul solar înaripat, deasupra unei porți cu fața spre +X. */
const wingedSun = (x: number, y: number, k: number): Part[] => [
  paint(new THREE.CylinderGeometry(2.4 * k, 2.4 * k, 1.2, 14).rotateZ(Math.PI / 2).translate(x, y, 0), GOLD),
  ...SIDES.flatMap((s) => [box(0.8, 2 * k, 6 * k, x, y - 0.6 * k, s * 5 * k, EGYPT.blue), box(0.9, 0.8 * k, 7 * k, x, y + 1.3 * k, s * 5.5 * k, GOLD)]),
];

const EGYPTIANS: Architecture = {
  castle: (team) => [
    box(92, 3, 90, -2, 0, 0, EGYPT.sand),
    // sala hipostilă, cu nava din mijloc mai înaltă și ferestre cu grilaj
    ...pylon(62, 36, 80, 3, -16, 3, 0, team),
    ...pylon(58, 16, 34, 1, -17, 43, 0, team),
    ...SIDES.flatMap((s) => spread(6, 21).map((x) => box(4, 8, 0.8, x - 17, 47, s * 16.9, DARK))),
    ...SIDES.flatMap((s) => awning(24, 18, -16, 44, s * 27, 8, team)),
    // pilonii, cu șanțurile catargelor și figuri pictate
    ...SIDES.flatMap((s) => [
      ...pylon(25, 84, 38, 5, 24, 3, s * 25, team),
      ...[-9, 9].flatMap((dz) => flag(39, 3, s * 25 + dz, 106, 15, team)),
      ...[-3.4, 3.4].flatMap((dz, i) => [
        beam([35.6, 14, s * 25 + dz], [33.6, 48, s * 25 + dz], 3.2, i ? EGYPT.red : EGYPT.blue),
        beam([33.4, 51, s * 25 + dz], [33, 57, s * 25 + dz], 3, i ? EGYPT.blue : EGYPT.red),
      ]),
    ]),
    // poarta dintre piloni
    ...pylon(18, 44, 16, 0.5, 25, 3, 0, team),
    box(1, 32, 9, 34.4, 3, 0, WOOD_DARK),
    ...wingedSun(34.6, 41, 1.1),
    // obeliscurile
    ...SIDES.flatMap((s) => [
      box(9, 4, 9, 46, 0, s * 12, EGYPT.granite),
      taper(6, 44, 6, 3.8, 3.8, 46, 4, s * 12, EGYPT.granite),
      taper(3.8, 5.5, 3.8, 0, 0, 46, 48, s * 12, GOLD),
    ]),
  ],
  tower: (team) => [
    ...pylon(31, 46, 31, 3.4, 0, 0, 0, team),
    ...onFourSides(() => [
      ...[-6.5, 0, 6.5].map((z) => beam([14.9, 7, z], [12.9, 34, z * 0.9], 2.2, EGYPT.shade)),
      ...spread(3, 9.4).map((z) => roundMerlon(6.2, 2.6, 12.4, 51, z)),
    ]),
    box(0.8, 11, 6, 15.4, 0, 0, WOOD_DARK),
    ...awning(17, 17, 0, 51, 0, 11, team),
    post(0.7, 12, 0, 62, 0, WOOD_DARK, 0.7, 5),
    box(0.6, 4, 9, 0, 69, 4.5, team),
  ],
  barracks: (team) => [
    box(38, 1.4, 52, -1, 0, 0, EGYPT.sand),
    ...pylon(27, 16, 48, 1.8, -6, 1.4, 0, team),
    // creneluri rotunjite pe marginea terasei
    ...spread(6, 19).map((z) => roundMerlon(6, 2, -17, 22.2, z)),
    ...SIDES.flatMap((s) => [-11.5, -4.5, 2.5].map((x) => place(roundMerlon(6, 2, 0, 0, 0), x, 22.2, s * 22, 0, Math.PI / 2))),
    ...awning(16, 28, -7, 22, 0, 8, team),
    // intrarea: doi piloni mici, poarta cu discul solar și catargele
    ...SIDES.flatMap((s) => [...pylon(10, 23, 12, 1.4, 11, 1.4, s * 10.5, team), ...flag(18, 0, s * 16, 40, 10, team), box(0.8, 5, 3, 7.4, 7, s * 20, DARK)]),
    box(6, 17, 10, 10.5, 1.4, 0, EGYPT.lime),
    box(0.8, 11.5, 6.4, 13.8, 1.4, 0, WOOD_DARK),
    ...wingedSun(13.9, 15.6, 0.6),
  ],
  wall: (len, i) => [
    taper(14, 31, len + 0.4, 9.4, len, 0, 0, 0, i % 3 ? EGYPT.lime : mix(EGYPT.lime, EGYPT.shade, 0.35)),
    taper(16, 5, len + 0.5, 13.6, len + 0.4, 0, 0, 0, EGYPT.shade),
    box(11, 1.4, len, 0, 30.4, 0, EGYPT.shade),
    roundMerlon(len * 0.82, 2.8, 3.6, 31.6, 0),
    // contraforturi pătrate din loc în loc
    ...(i % 6 === 3 ? [taper(10, 35, len * 1.2, 7.4, len, 6.4, 0, 0, EGYPT.lime), box(8.4, 1.6, len * 1.1, 6, 34.6, 0, EGYPT.shade)] : []),
  ],
  gatePost: (team) => pylon(20, 46, 20, 2.4, 0, 0, 0, team),
  rubble: [EGYPT.shade, EGYPT.brick],
};

// ---------------------------------------------------------------- vikingi

/*
 * Cetatea ca la Trelleborg: val de pământ rotund, cu fața din stejar și palisadă deasupra, și turnuri de lemn la porți.
 * Baraca e casa lungă de acolo: pereți arcuiți ca o corabie, sprijiniți pe un rând de proptele înclinate, coamă curbă
 * și capete de dragon la frontoane. Castelul e sala mare a unui rege (ca la Lejre), pe o movilă. Pe pereți stau
 * scuturi, iar steagul e cel cu corbul.
 */
const VIKING = { oak: 0x8b6540, oakDark: 0x523720, shingle: 0x5f4a36, turf: 0x66853d, turfDark: 0x557233, cream: 0xe9ddbd, iron: 0x8b8f94 };

/** Scut rotund cu fața spre +X, cu umbo de fier. */
const shield = (r: number, x: number, y: number, z: number, color: number): Part[] => [
  paint(new THREE.CylinderGeometry(r, r, 0.9, 14).rotateZ(Math.PI / 2).translate(x, y, z), color),
  paint(new THREE.CylinderGeometry(r * 0.2, r * 0.32, 1.2, 8).rotateZ(-Math.PI / 2).translate(x + 0.8, y, z), VIKING.iron),
];

/** Cap de dragon pe un gât curbat, care privește spre `s` × z; `k` îi dă mărimea. */
const dragon = (x: number, y: number, z: number, s: number, k: number): Part[] => [
  beam([x, y - 2 * k, z - s * k], [x, y + 4 * k, z + s * k], 1.9 * k, VIKING.oakDark),
  beam([x, y + 3.6 * k, z + s * 0.6 * k], [x, y + 7 * k, z + s * 3.4 * k], 1.7 * k, VIKING.oakDark),
  beam([x, y + 7 * k, z + s * 2.6 * k], [x, y + 6.4 * k, z + s * 8 * k], 1.8 * k, VIKING.oakDark),
  beam([x, y + 7.4 * k, z + s * 3 * k], [x, y + 9.6 * k, z + s * 1.2 * k], 0.8 * k, GOLD),
];

/** Casă lungă pe axa z: pereții se strâng spre capete, iar coama e curbată ca o chilă de corabie. */
function longhouse(w: number, wallH: number, roofH: number, len: number, y: number, team: number): Part[] {
  const end = (z: number) => (2 * z) / len;
  const half = (z: number) => (w / 2) * (1 - 0.3 * end(z) ** 2);
  const ridge = (z: number) => y + wallH + roofH * (1 - 0.26 * end(z) ** 2);
  const roof = mix(VIKING.shingle, team, 0.6);
  // `out` lățește streașina, `t` spune cât urcă fâșia pe pantă: trei fâșii suprapuse par rânduri de șindrilă.
  const strip = (from: number, to: number, out: number, color: number): Part => {
    const geo = new THREE.BoxGeometry(1, 1, len + 6, 1, 1, 14);
    return bend(geo, color, (v) => {
      const t = v.y > 0 ? to : from;
      const eave = half(v.z) + 4;
      v.set(Math.sign(v.x) * (eave * (1 - t) + (v.y > 0 ? 0 : out)), y + wallH - 2 + (ridge(v.z) - y - wallH + 2) * t, v.z);
    });
  };
  const span = len / 2 - 1;
  return [
    bend(new THREE.BoxGeometry(2, wallH, len, 1, 1, 14).translate(0, y + wallH / 2, 0), VIKING.oak, (v) => v.setX(Math.sign(v.x) * half(v.z))),
    ...spread(Math.round(len / 5), span).flatMap((z) => SIDES.map((s) => box(1.4, wallH, 1.4, s * half(z), y, z, VIKING.oakDark))),
    ...spread(Math.round(len / 8), span - 3).flatMap((z) => SIDES.map((s) => beam([s * (half(z) + 5.5), y, z], [s * (half(z) + 0.6), y + wallH - 1, z], 1.2, VIKING.oakDark))),
    strip(0, 0.4, 0, roof),
    strip(0.34, 0.72, 0.9, mix(roof, 0x000000, 0.16)),
    strip(0.66, 1, 0.9, roof),
    ...spread(9, len / 2 + 2).slice(1).map((z, i, all) => {
      const from = i === 0 ? -len / 2 - 2 : all[i - 1];
      return beam([0, ridge(from), from], [0, ridge(z), z], 1.8, VIKING.oakDark);
    }),
    // scândurile încrucișate ale frontoanelor și dragonii
    ...SIDES.flatMap((s) => {
      const z = s * (len / 2 + 3);
      const top = ridge(z);
      const eave = half(z) + 4;
      return [...SIDES.map((t) => beam([t * eave, y + wallH - 2, z], [-t * eave * 0.12, top + (top - y - wallH) * 0.12, z], 1.5, VIKING.oakDark)), ...dragon(0, top, z, s, Math.max(1, w / 26))];
    }),
  ];
}

/** Steagul cu corb: triunghi cu marginea rotunjită, pe un par. */
const raven = (x: number, y: number, z: number, h: number, k: number, team: number): Part[] => [
  post(0.7 * k, h, x, y, z, VIKING.oakDark, 0.7 * k, 5),
  taper(0.6, 8 * k, 12 * k, 0.6, 12 * k, x, y + h - 8.5 * k, z + 6 * k, team),
  taper(0.6, 4 * k, 7 * k, 0.6, 12 * k, x, y + h - 12.5 * k, z + 6 * k, team),
  // corbul, cu aripile ridicate
  ...SIDES.map((s) => beam([x, y + h - 7 * k, z + 6 * k], [x, y + h - 2.6 * k, z + (6 + s * 4.6) * k], 1.5 * k, DARK)),
  beam([x, y + h - 4.6 * k, z + 6 * k], [x, y + h - 10 * k, z + 6 * k], 1.3 * k, DARK),
];

const VIKINGS: Architecture = {
  castle: (team) => [
    // movila, cu palisadă pe margine și scări spre intrare
    paint(new THREE.CylinderGeometry(43, 51, 18, 30).translate(0, 9, 0), VIKING.turf),
    paint(new THREE.CylinderGeometry(41, 41, 1, 30).translate(0, 18.2, 0), VIKING.oak),
    ...Array.from({ length: 52 }, (_, i) => (i / 52) * Math.PI * 2)
      .filter((a) => Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) > 0.32)
      .map((a) => stake(2.3, 28, Math.cos(a) * 43, 5, Math.sin(a) * 43, VIKING.oak)),
    ...[0, 1, 2, 3, 4].map((i) => box(4, 18 - i * 3.6, 20, 41 + i * 2.8, 0, 0, i % 2 ? WOOD : VIKING.oak)),
    ...longhouse(42, 20, 48, 70, 18.6, team),
    // pridvorul intrării, cu dragon
    box(16, 21, 15, 24, 18.6, 0, VIKING.oak),
    ...turn([taper(23, 17, 22, 0, 22, 0, 0, 0, mix(VIKING.shingle, team, 0.6)), ...dragon(0, 17, 11, 1, 1.5)], Math.PI / 2, 24, 38, 0),
    box(1, 15, 9, 32.2, 18.6, 0, WOOD_DARK),
    ...SIDES.flatMap((s) => [box(2.4, 21, 2.4, 32, 18.6, s * 7, VIKING.oakDark), ...[13, 21, 29].flatMap((z, i) => shield(4.6, 23.5 - i * 1.6, 31, s * z, i % 2 ? VIKING.cream : team))]),
    // fumarul de pe coamă și steagurile
    box(9, 9, 12, 0, 83, 0, VIKING.oak),
    taper(15, 8, 18, 0, 18, 0, 92, 0, mix(VIKING.shingle, team, 0.6)),
    ...raven(0, 96, 0, 34, 1.7, team),
    ...SIDES.flatMap((s) => raven(48, 0, s * 14, 52, 1.1, team)),
  ],
  tower: (team) => [
    taper(24, 40, 24, 19, 19, 0, 0, 0, VIKING.oak),
    box(0.8, 12, 7, 12, 0, 0, DARK),
    ...onFourSides(() => [
      beam([14.4, 0, 14.4], [11, 42, 11], 2.8, VIKING.oakDark),
      beam([13.4, 3, -12.6], [11, 38, 10.4], 1.5, VIKING.oakDark),
      beam([13.4, 3, 12.6], [11, 38, -10.4], 1.5, VIKING.oakDark),
      // parapetul cu scuturi
      box(1.4, 7, 31, 15, 42, 0, VIKING.oak),
      ...spread(3, 10).flatMap((z, i) => shield(4, 16.3, 46, z, i % 2 ? VIKING.cream : team)),
      box(1.8, 17, 1.8, 13.4, 42, 13.4, VIKING.oakDark),
    ]),
    box(32, 2, 32, 0, 40, 0, VIKING.oakDark),
    taper(37, 8, 37, 22, 22, 0, 58, 0, mix(VIKING.shingle, team, 0.6)),
    taper(24, 15, 24, 1, 1, 0, 65.4, 0, mix(mix(VIKING.shingle, team, 0.6), 0x000000, 0.14)),
    ...SIDES.flatMap((s) => dragon(0, 64, s * 14, s, 1)),
  ],
  barracks: (team) => [
    ...longhouse(25, 11, 19, 44, 0, team),
    // ușa și scuturile de sub streașină
    box(3, 10, 7, 12, 0, 0, WOOD_DARK),
    ...SIDES.map((s) => box(4.4, 12, 1.6, 12.4, 0, s * 4.2, VIKING.oakDark)),
    ...SIDES.flatMap((s) => [8.4, 13.4, 18.2].flatMap((z, i) => shield(2.7, 13 - i * 0.8, 6, s * z, i % 2 ? VIKING.cream : team))),
    // fumarul
    box(4, 4, 6, 0, 28, 0, VIKING.oak),
    taper(7, 4, 9, 0, 9, 0, 32, 0, mix(VIKING.shingle, team, 0.6)),
    ...raven(20, 0, -15, 36, 0.9, team),
  ],
  wall: (len, i) => [
    // spre interior valul e o pantă de iarbă; în afară, trunchiurile de stejar coboară până jos
    taper(14, 20, len + 0.6, 7, len + 0.3, -3, 0, 0, i % 2 ? VIKING.turf : VIKING.turfDark),
    box(7, 1.2, len, -1.6, 20, 0, WOOD),
    ...[-1, 0, 1].map((k) => {
      const h = 34 + ((i * 7 + k * 3 + 9) % 3) * 1.2;
      return stake(len / 6 + 0.1, h, 3.6, 0, (k * len) / 3, (i + k) % 2 ? VIKING.oak : 0x7c5835);
    }),
    ...[12, 25].map((y) => box(1.4, 2, len, 5.2, y, 0, VIKING.oakDark)),
  ],
  gatePost: (team) => [
    taper(20, 38, 20, 16, 16, 0, 0, 0, VIKING.oak),
    ...onFourSides(() => [box(2.4, 44, 2.4, 9, 0, 9, VIKING.oakDark), ...shield(4, 9.4, 28, 0, team)]),
    box(21, 1.8, 21, 0, 38, 0, VIKING.oakDark),
    ...onFourSides(() => [box(1.4, 5, 20, 9.6, 39.8, 0, VIKING.oak)]),
    ...turn(dragon(0, 43, 9, 1, 1.4), Math.PI / 2),
  ],
  rubble: [VIKING.oakDark, WOOD],
};

/** Atlanții sunt doar pentru teste, deci împrumută clădirile romanilor. */
export const ARCHITECTURE: Record<CivId, Architecture> = {
  romani: ROMANS,
  daci: DACIANS,
  egipteni: EGYPTIANS,
  vikingi: VIKINGS,
  atlanti: ROMANS,
};
