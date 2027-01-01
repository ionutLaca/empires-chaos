// Cum ocolește o unitate pe cine stă pe loc. Unitățile nu se împing: cine luptă stă înfipt, iar cine vine o ia pe lângă el.
// Fiecare obstacol acoperă un unghi din ce are în față cel care merge; el alege direcția liberă cea mai apropiată de
// drumul drept. Ideea e din jocurile de strategie („sonar avoidance”): mult mai ușoară decât un motor de fizică și fără
// întâmplare, deci meciul iese la fel pe server, în browser și în teste.

import type { Vec } from './map';

/** Ceva care stă pe loc. */
export interface Obstacle extends Vec {
  /** Cât de aproape de centrul lui poate trece centrul celui care merge. */
  clear: number;
}

/** Cât de departe în față se uită cel care merge (până la marginea obstacolului). */
export const LOOK_AHEAD = 20;
/** Lipit de un obstacol se poate merge pe marginea lui, dar nu spre el (radiani, de o parte și de alta). */
const TOUCHING = 1.5;
const TOUCHING_COS = Math.cos(TOUCHING);

/** True dacă pe drumul drept spre `goal` nu stă nimeni, pe primele `look` unități: mai departe nu contează (sau nu merge). */
export function isClear(at: Vec, goal: Vec, obstacles: readonly Obstacle[], look: number): boolean {
  const gx = goal.x - at.x;
  const gy = goal.y - at.y;
  const len = Math.sqrt(gx * gx + gy * gy) || 1;
  const far = Math.min(look, len);
  for (const { x, y, clear } of obstacles) {
    const dx = x - at.x;
    const dy = y - at.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= (clear + far) ** 2) continue;
    const along = (dx * gx + dy * gy) / len;
    if (along <= 0) continue;
    if (d2 <= clear * clear ? along * along > d2 * TOUCHING_COS ** 2 : Math.abs(dx * gy - dy * gx) < clear * len) return false;
  }
  return true;
}

/** Unghiurile acoperite de obstacole, față de drumul drept (refolosite, ca să nu facem gunoi la fiecare pas). */
const starts: number[] = [];
const ends: number[] = [];

/**
 * Cu cât trebuie să se abată (radiani) cel aflat în `at` de la drumul drept spre `goal`, ca să nu intre în nimeni pe
 * primele `look` unități, dacă ocolește pe partea `side` (1 sau -1); Infinity dacă ar trebui să se abată peste `most`.
 */
export function detour(at: Vec, goal: Vec, obstacles: readonly Obstacle[], look: number, most: number, side: number): number {
  const straight = Math.atan2(goal.y - at.y, goal.x - at.x);
  let n = 0;
  for (const { x, y, clear } of obstacles) {
    const dx = x - at.x;
    const dy = y - at.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= (clear + look) ** 2) continue;
    const half = d2 > clear * clear ? Math.min(TOUCHING, Math.asin(clear / Math.sqrt(d2))) : TOUCHING;
    // Unghiul spre obstacol, măsurat pe partea pe care ocolim, între 0 și 2π.
    let middle = side * (Math.atan2(dy, dx) - straight);
    middle -= 2 * Math.PI * Math.floor(middle / (2 * Math.PI));
    starts[n] = middle - half;
    ends[n++] = middle + half;
  }
  // Se abate până iese din toate unghiurile acoperite. (Cel care începe înainte de 0 se vede și de partea cealaltă.)
  let turn = 0;
  for (let moved = true; moved; ) {
    moved = false;
    for (let i = 0; i < n; i++) {
      const back = ends[i] > 2 * Math.PI ? 2 * Math.PI : 0;
      if ((starts[i] < turn + 1e-6 && ends[i] > turn + 1e-6) || (back && ends[i] - back > turn + 1e-6)) {
        turn = starts[i] < turn + 1e-6 ? ends[i] : ends[i] - back;
        moved = true;
        if (turn > most) return Infinity;
      }
    }
  }
  return turn;
}
