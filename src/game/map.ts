import { BARRACKS, BASE, LANE_WIDTH, MAP_MARGIN, PLAZA_RADIUS, TOWER, WORLD_SIZE } from './config';

export interface Vec {
  x: number;
  y: number;
}

const M = MAP_MARGIN;
const F = WORLD_SIZE - MAP_MARGIN;
const MID = WORLD_SIZE / 2;

/**
 * Pozițiile castelelor, în cruce, la mijlocul fiecărei laturi,
 * în sensul acelor de ceasornic: sus, dreapta, jos, stânga.
 */
export const CASTLE_POS: Vec[] = [
  { x: MID, y: M },
  { x: F, y: MID },
  { x: MID, y: F },
  { x: M, y: MID },
];

/** Colțurile hărții. Colțul k se află între baza k și baza k+1 (dreapta-sus, dreapta-jos, stânga-jos, stânga-sus). */
export const CORNER_POS: Vec[] = [
  { x: F, y: M },
  { x: F, y: F },
  { x: M, y: F },
  { x: M, y: M },
];

export const CENTER: Vec = { x: MID, y: MID };

const CORNER_NODE = (k: number) => 4 + k;
export const CENTER_NODE = 8;

/** Nodurile grafului de culoare: 4 castele (0-3), 4 colțuri (4-7), centrul (8). */
export const NODES: Vec[] = [...CASTLE_POS, ...CORNER_POS, CENTER];

/**
 * Culoarele, ca pe harta originală: un pătrat pe marginile hărții (de la fiecare castel spre cele
 * două colțuri vecine) și o cruce prin mijloc (de la fiecare castel spre centru).
 */
export const LANE_EDGES: [number, number][] = [
  ...[0, 1, 2, 3].flatMap((k): [number, number][] => [
    [k, CORNER_NODE(k)],
    [CORNER_NODE(k), (k + 1) % 4],
  ]),
  ...[0, 1, 2, 3].map((k): [number, number] => [k, CENTER_NODE]),
];

/** Lungimea unui vector. (Math.hypot e de câteva ori mai lent, iar simularea măsoară mii de distanțe la fiecare pas.) */
export function length(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

export function dist(a: Vec, b: Vec): number {
  return length(a.x - b.x, a.y - b.y);
}

/** Baza vizată de fiecare culoar al unei baze: vecinul următor (în sensul acelor de ceasornic), cel dinainte, opusul (prin centru). */
export function laneTargets(slot: number): number[] {
  return [(slot + 1) % 4, (slot + 3) % 4, (slot + 2) % 4];
}

/** Culoarele unei baze, de la stânga la dreapta, așa cum se văd din castel când privești spre centrul hărții. */
export const LANE_NAMES = ['Left', 'Middle', 'Right'];

/** Baza de la capătul fiecărui culoar, în ordinea din LANE_NAMES. */
export function lanesLeftToRight(slot: number): number[] {
  return [(slot + 1) % 4, (slot + 2) % 4, (slot + 3) % 4];
}

/** Numele culoarului care duce de la baza `slot` la baza `lane`, văzut din castelul bazei `slot`. */
export function laneName(slot: number, lane: number): string {
  return LANE_NAMES[lanesLeftToRight(slot).indexOf(lane)];
}

/**
 * Drumul fix al unui culoar, ca listă de noduri: spre vecini pe margine (prin colțul dintre ei),
 * spre baza opusă prin centru.
 */
export function laneRoute(slot: number, target: number): number[] {
  if (target === (slot + 1) % 4) return [slot, CORNER_NODE(slot), target];
  if (target === (slot + 3) % 4) return [slot, CORNER_NODE(target), target];
  if (target === (slot + 2) % 4) return [slot, CENTER_NODE, target];
  throw new Error(`No lane from base ${slot} to base ${target}`);
}

/**
 * Cel mai scurt drum (Dijkstra) între două noduri, ca listă de indici de noduri, inclusiv capetele.
 * `avoid` scoate un culoar din calcul (de exemplu, cel pe care unitatea tocmai a venit).
 */
export function shortestPath(from: number, to: number, avoid?: [number, number]): number[] {
  const n = NODES.length;
  const best = new Array<number>(n).fill(Infinity);
  const prev = new Array<number>(n).fill(-1);
  const done = new Array<boolean>(n).fill(false);
  best[from] = 0;
  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && (u === -1 || best[i] < best[u])) u = i;
    if (u === -1 || best[u] === Infinity) break;
    done[u] = true;
    for (const [a, b] of LANE_EDGES) {
      if (avoid && ((a === avoid[0] && b === avoid[1]) || (a === avoid[1] && b === avoid[0]))) continue;
      const v = a === u ? b : b === u ? a : -1;
      if (v === -1) continue;
      const d = best[u] + dist(NODES[u], NODES[v]);
      if (d < best[v]) {
        best[v] = d;
        prev[v] = u;
      }
    }
  }
  const path: number[] = [];
  for (let at = to; at !== -1; at = prev[at]) path.unshift(at);
  return path[0] === from ? path : [];
}

/** Culoarele de pe marginea hărții formează un inel: baza 0, colțul 4, baza 1, colțul 5, baza 2, colțul 6, baza 3, colțul 7. */
const RING = [0, 4, 1, 5, 2, 6, 3, 7];

/**
 * Drumul care continuă pe marginea hărții din nodul `from`, în același sens în care a venit unitatea (din `prev`,
 * vecinul lui pe inel), până la primul nod pentru care `stop` e adevărat. Întoarce [from, ..., nodul găsit],
 * sau null dacă `from` și `prev` nu sunt vecini pe inel, sau dacă drumul ar trece prin nodul `avoid` (baza proprie).
 */
export function ringRoute(from: number, prev: number, stop: (node: number) => boolean, avoid: number): number[] | null {
  const i = RING.indexOf(from);
  const j = RING.indexOf(prev);
  if (i < 0 || j < 0) return null;
  const dir = j === (i + 7) % 8 ? 1 : j === (i + 1) % 8 ? -1 : 0;
  if (dir === 0) return null;
  const path = [from];
  for (let k = i, n = 0; n < RING.length; n++) {
    k = (k + dir + RING.length) % RING.length;
    const node = RING[k];
    if (node === avoid) return null;
    path.push(node);
    if (stop(node)) return path;
  }
  return null;
}

/** Distanța de la un punct la segmentul [a, b]. */
export function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  return length(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

export function nearestNode(p: Vec): number {
  let bestI = 0;
  let bestD = Infinity;
  NODES.forEach((node, i) => {
    const d = dist(p, node);
    if (d < bestD) {
      bestD = d;
      bestI = i;
    }
  });
  return bestI;
}

export function pathLength(nodes: number[]): number {
  let total = 0;
  for (let i = 1; i < nodes.length; i++) total += dist(NODES[nodes[i - 1]], NODES[nodes[i]]);
  return total;
}

// ---------------------------------------------------------------- cetățile: porți, turnuri, barăci și zidul din spate

/** Intrarea unui culoar în cetate: două turnuri și baraca dintre ele. */
export interface GateLayout {
  /** Baza spre care duce culoarul care iese pe poartă (una din laneTargets). */
  lane: number;
  /** Direcția culoarului (vector unitar, dinspre castel). */
  dir: Vec;
  /** Pozițiile celor două turnuri care păzesc poarta, de o parte și de alta a culoarului. */
  towers: [Vec, Vec];
  /** Baraca din care ies valurile culoarului: pe mijlocul lui, între cele două turnuri. */
  barracks: Vec;
}

/** Cât de departe de mijlocul culoarului stau cele două turnuri. */
const TOWER_SIDE = BARRACKS.radius + BASE.gatePassage + TOWER.radius;

/**
 * Porțile cetății unei baze: câte una pentru fiecare culoar care pleacă din castel
 * (două pe margini, spre colțuri, și una spre centru).
 */
export function baseGates(slot: number): GateLayout[] {
  const c = CASTLE_POS[slot];
  return LANE_EDGES.filter(([a, b]) => a === slot || b === slot).map(([a, b]) => {
    const end = a === slot ? b : a;
    const lane = laneTargets(slot).find((target) => laneRoute(slot, target)[1] === end)!;
    const o = NODES[end];
    const len = length(o.x - c.x, o.y - c.y);
    const dir = { x: (o.x - c.x) / len, y: (o.y - c.y) / len };
    const ahead = BASE.gateDistance;
    const at = (side: number): Vec => ({ x: c.x + dir.x * ahead - dir.y * side, y: c.y + dir.y * ahead + dir.x * side });
    return { lane, dir, towers: [at(-TOWER_SIDE), at(TOWER_SIDE)], barracks: at(0) };
  });
}

/** Zidul din spatele castelului, pe partea fără culoar: un arc de cerc între cele două turnuri din spate. */
export const BACK_WALL = {
  /** Raza arcului (de la centrul castelului): trece chiar prin turnuri. */
  radius: Math.hypot(BASE.gateDistance, TOWER_SIDE),
  /** Cât se întinde de o parte și de alta a direcției din spate, până la turnuri (radiani). */
  halfAngle: Math.atan2(BASE.gateDistance, TOWER_SIDE),
};
/** Până unde se poate merge în spatele castelului: fața dinăuntru a zidului. */
const WALL_FACE = BACK_WALL.radius - BASE.wallHalfThickness;

/** Direcția din spatele unui castel (vector unitar): toate privesc spre centrul hărții. */
export function backOf(c: Vec): Vec {
  const d = dist(c, CENTER);
  return { x: (c.x - CENTER.x) / d, y: (c.y - CENTER.y) / d };
}

/** True dacă p e în partea din spate a cetății (văzut din castel, în dreptul zidului). */
function towardWall(p: Vec, c: Vec): boolean {
  const back = backOf(c);
  return (p.x - c.x) * back.x + (p.y - c.y) * back.y > dist(p, c) * Math.cos(BACK_WALL.halfAngle);
}

// ---------------------------------------------------------------- unde se poate merge

/**
 * True dacă un cerc de rază `r` cu centrul în p stă în întregime pe teren de mers:
 * pe un culoar, în piața din centru sau pe terenul din jurul unei cetăți (în spate, doar până la zid).
 * Iarba dintre culoare nu se poate călca.
 */
export function onWalkableGround(p: Vec, r = 0): boolean {
  if (dist(p, CENTER) <= PLAZA_RADIUS - r) return true;
  for (const c of CASTLE_POS) {
    const d = dist(p, c);
    if (d <= WALL_FACE - r || (d <= BASE.groundRadius - r && !towardWall(p, c))) return true;
  }
  for (const [a, b] of LANE_EDGES) if (distToSegment(p, NODES[a], NODES[b]) <= LANE_WIDTH / 2 - r) return true;
  return false;
}

/** Cel mai apropiat punct de p unde un cerc de rază r stă pe teren de mers (p însuși, dacă e deja acolo). */
export function clampToWalkable(p: Vec, r = 0): Vec {
  if (onWalkableGround(p, r)) return p;
  let best = p;
  let bestD = Infinity;
  const tryPoint = (q: Vec) => {
    const dq = dist(p, q);
    if (dq < bestD) {
      bestD = dq;
      best = q;
    }
  };
  const tryCircle = (c: Vec, radius: number) => {
    const d = dist(p, c) || 1;
    tryPoint({ x: c.x + ((p.x - c.x) / d) * (radius - r), y: c.y + ((p.y - c.y) / d) * (radius - r) });
  };
  tryCircle(CENTER, PLAZA_RADIUS);
  for (const c of CASTLE_POS) {
    if (!towardWall(p, c)) {
      tryCircle(c, BASE.groundRadius);
      continue;
    }
    tryCircle(c, WALL_FACE);
    // Dincolo de capătul zidului (pe lângă turnul din spate): înapoi pe unde a venit, nu prin zid.
    const back = backOf(c);
    const side = back.x * (p.y - c.y) - back.y * (p.x - c.x) < 0 ? -1 : 1;
    const a = side * (BACK_WALL.halfAngle + 0.001);
    const end = { x: back.x * Math.cos(a) - back.y * Math.sin(a), y: back.y * Math.cos(a) + back.x * Math.sin(a) };
    const along = (p.x - c.x) * end.x + (p.y - c.y) * end.y;
    const reach = Math.max(WALL_FACE, Math.min(BASE.groundRadius, along + r)) - r;
    tryPoint({ x: c.x + end.x * reach, y: c.y + end.y * reach });
  }
  for (const [a, b] of LANE_EDGES) {
    const A = NODES[a];
    const B = NODES[b];
    const abx = B.x - A.x;
    const aby = B.y - A.y;
    const t = Math.max(0, Math.min(1, ((p.x - A.x) * abx + (p.y - A.y) * aby) / (abx * abx + aby * aby)));
    tryCircle({ x: A.x + abx * t, y: A.y + aby * t }, LANE_WIDTH / 2);
  }
  return best;
}
