// Formațiile de luptă: un eveniment care poate apărea (sau nu) o dată pe meci.
// Când apare, jocul se oprește și fiecare jucător alege o formație pentru valurile lui de acum înainte,
// sau o sumă de aur (și atunci soldații lui merg fiecare cu viteza proprie, ca până atunci).
// Cifrele formațiilor sunt provizorii (fără balansare deocamdată); aurul din „War Chest” și durata șarjei
// de la „Wedge” sunt alese din meciuri între calculatoare.

import { isRangedKind, type UnitKind } from './civs';
import type { BuffEffect } from './heroes';

export type FormationId = 'wedge' | 'line' | 'shieldWall';
/** Ce poate alege un jucător la eveniment: o formație sau aurul. */
export type FormationPick = FormationId | 'gold';

export const FORMATION_IDS: FormationId[] = ['wedge', 'line', 'shieldWall'];
export const FORMATION_PICKS: FormationPick[] = [...FORMATION_IDS, 'gold'];

export interface FormationDef {
  id: FormationId;
  name: string;
  /** Agresivă, balansată sau defensivă (textul din pop-up). */
  style: string;
  /** Ce face formația, pe scurt (textul din pop-up). */
  describe: string;
  /** Viteza formației, din vitezele soldaților ei (fără mașinile de asediu, în afară de `waitsForSiege`). */
  pace(speeds: number[]): number;
  /**
   * True: cât timp formația are mașini de asediu, merge cu pasul lor (fără alt minus), dar nu le așteaptă.
   * Altfel mașinile vin la urmă, în ritmul lor. După prima luptă, mașinile de asediu ies din orice formație.
   */
  waitsForSiege?: boolean;
  /** Bonusul permanent al soldaților care merg în formație. */
  bonus: BuffEffect;
  /** Bonusul din șarjă, timp de `chargeSeconds` secunde de fiecare dată când formația dă de un inamic nou; doar la pană. */
  charge?: BuffEffect;
  chargeSeconds?: number;
  /** Cât de departe urmăresc soldații un inamic (multiplicator al distanței obișnuite). */
  leash: number;
  /** Distanța dintre soldați, în rânduri și în lateral. */
  spacing: number;
}

export const FORMATIONS: Record<FormationId, FormationDef> = {
  // Pana (cuneus la romani, svinfylking la vikingi): vârful sparge linia inamică.
  wedge: {
    id: 'wedge',
    name: 'Wedge',
    style: 'Aggressive',
    describe: 'A V-shaped spearhead. Marches at the average pace of the group and hits harder for a few seconds every time it meets new enemies, but is less armored.',
    pace: (s) => s.reduce((a, b) => a + b, 0) / s.length,
    bonus: { armor: -1 },
    charge: { damageMult: 1.2 },
    chargeSeconds: 8,
    leash: 1,
    spacing: 12,
  },
  // Linia de bătaie: rânduri de câte trei, pedestrașii în față, arcașii în spate.
  line: {
    id: 'line',
    name: 'Battle Line',
    style: 'Balanced',
    describe: 'Ranks of three: melee in front, archers and priests behind. Marches at the pace of the slowest soldier, with a small bonus to damage and armor.',
    pace: (s) => Math.min(...s),
    bonus: { damageMult: 1.05, armor: 1 },
    leash: 1,
    spacing: 12,
  },
  // Zidul de scuturi (testudo la romani): pedestrașii în formă de U (în față și pe laturi), arcașii înăuntru.
  shieldWall: {
    id: 'shieldWall',
    name: 'Shield Wall',
    style: 'Defensive',
    describe:
      'A tight U of shields: melee in front and on the flanks, archers and priests inside. Slower, but much better armored, and the soldiers hold their ranks instead of chasing. With siege engines, it marches at their pace.',
    // 10% sub pasul celui mai lent soldat; cu mașini de asediu, exact pasul lor (sunt oricum cele mai lente).
    pace: (s) => Math.min(...s) * 0.9,
    waitsForSiege: true,
    bonus: { armor: 3 },
    leash: 0.6,
    spacing: 10,
  },
};

/** Evenimentul: în ce meciuri apare și când. */
export const FORMATION_EVENT = {
  /** Șansa ca evenimentul să apară într-un meci. */
  chance: 0.8,
  /** Dacă apare, e la fel de probabil să fie devreme sau târziu: la începutul unuia din valurile astea. */
  earlyWaves: [3, 6] as const,
  lateWaves: [12, 18] as const,
  /** În multiplayer, după câte secunde adevărate alege calculatorul pentru cine n-a ales (altfel meciul ar sta pe loc). */
  onlineSeconds: 30,
};

/**
 * Aurul oferit în locul formației; crește cu numărul valului la care apare evenimentul. Cât face o formație s-a măsurat
 * în meciuri între calculatoare: cu mult mai puțin aur, cine îl alege pierde aproape sigur.
 */
const WAR_CHEST = { base: 1100, perWave: 110 };

export function formationGold(wave: number): number {
  return WAR_CHEST.base + WAR_CHEST.perWave * wave;
}

/** Locul unui soldat în formație, față de punctul de conducere: câți pași în spate și câți în lateral. */
export interface Rank {
  back: number;
  side: number;
}

/** Linia de luptă a unui tip de unitate: 0 = grele și pedestrași, 1 = arcași și preoți, 2 = mașini de asediu. */
const lineOf = (k: UnitKind) => (k === 'siege' ? 2 : isRangedKind(k) ? 1 : 0);

/**
 * Locurile soldaților unui grup în formație, în ordinea în care vin (`kinds` e deja ordonat:
 * grele, pedestrași, arcași, preoți, asediu). Punctul de conducere e la mijlocul primului rând.
 */
export function formationRanks(id: FormationId, kinds: UnitKind[]): Rank[] {
  const s = FORMATIONS[id].spacing;
  const ranks: Rank[] = new Array(kinds.length);
  const idx = (line: number) => kinds.flatMap((k, i) => (lineOf(k) === line ? [i] : []));
  const [front, archers, siege] = [idx(0), idx(1), idx(2)];
  let row = 0;
  /** Pune unitățile date în rânduri de lățimea dată (ultimul rând, dacă e incomplet, rămâne centrat). */
  const fill = (list: number[], width: (row: number) => number) => {
    let i = 0;
    while (i < list.length) {
      const n = Math.min(width(row), list.length - i);
      for (let c = 0; c < n; c++) ranks[list[i + c]] = { back: row * s, side: (c - (n - 1) / 2) * s };
      i += n;
      row++;
    }
  };

  if (id === 'wedge') {
    // Vârful are un singur soldat, fiecare rând are cu unul mai mult (cel mult 5, cât încape pe culoar).
    fill(front, (r) => Math.min(r + 1, 5));
    fill(archers, () => 3);
  } else if (id === 'line') {
    fill(front, () => 3);
    fill(archers, () => 3);
  } else {
    // Zidul de scuturi, în formă de U deschis în spate: un rând de pedestrași în față (cel mult 4),
    // restul pe cele două laturi (câte unul în stânga și în dreapta, rând după rând), arcașii înăuntrul U-ului.
    // Niciun pedestraș nu merge în spatele arcașilor.
    const width = Math.min(4, Math.max(front.length, 1));
    const half = (width - 1) / 2;
    fill(front.slice(0, width), () => width);
    const arms = front.slice(width);
    // Înăuntrul U-ului încap width - 2 arcași pe rând (cel puțin unul).
    const inner = Math.max(1, width - 2);
    const rows = Math.max(Math.ceil(arms.length / 2), Math.ceil(archers.length / inner));
    let a = 0;
    let r = 0;
    for (let k = 0; k < rows; k++) {
      // Laturile U-ului: câte un pedestraș în stânga și în dreapta.
      for (const side of [-half, half]) if (a < arms.length) ranks[arms[a++]] = { back: row * s, side: side * s };
      // Arcașii, între laturi (centrați).
      const n = Math.min(inner, archers.length - r);
      for (let c = 0; c < n; c++) ranks[archers[r + c]] = { back: row * s, side: (c - (n - 1) / 2) * s };
      r += n;
      row++;
    }
  }
  fill(siege, () => 2);
  return ranks;
}
