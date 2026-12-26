// Sistemul de counter-e („cine bate pe cine”), ca în majoritatea jocurilor de strategie:
// infanteria bate cavaleria, cavaleria bate arcașii, arcașii bat infanteria.
// Mașinile de asediu distrug castele, dar cavaleria le prinde ușor, iar săgețile le fac puțin rău.
// Preoții nu bat pe nimeni anume (ajută armata cu vraja lor), iar cavaleria îi prinde ușor, ca pe arcași.
// Deocamdată e o versiune de bază; mai târziu vom adăuga tipuri de armură (light / heavy) și sulițași / spadasini.

import type { UnitClass } from './civs';

export const UNIT_CLASSES: UnitClass[] = ['infantry', 'archer', 'priest', 'cavalry', 'siege'];

/** Avantajul unui counter (daune înmulțite) și dezavantajul invers. */
export const STRONG = 1.5;
export const WEAK = 0.75;

/** COUNTERS[atacator][apărător] = multiplicatorul de daune. */
export const COUNTERS: Record<UnitClass, Record<UnitClass, number>> = {
  infantry: { infantry: 1, archer: WEAK, priest: 1, cavalry: STRONG, siege: 1 },
  archer: { infantry: STRONG, archer: 1, priest: 1, cavalry: WEAK, siege: 0.5 },
  priest: { infantry: 1, archer: 1, priest: 1, cavalry: 1, siege: 0.5 },
  cavalry: { infantry: WEAK, archer: STRONG, priest: STRONG, cavalry: 1, siege: STRONG },
  siege: { infantry: 1.25, archer: 1.25, priest: 1.25, cavalry: 0.5, siege: 1 },
};

/** Multiplicatorul de daune când o unitate de clasa `attacker` lovește una de clasa `defender`. */
export function counterMultiplier(attacker: UnitClass, defender: UnitClass): number {
  return COUNTERS[attacker][defender];
}

export const CLASS_NAMES: Record<UnitClass, string> = {
  infantry: 'Infantry',
  archer: 'Archer',
  priest: 'Priest',
  cavalry: 'Cavalry',
  siege: 'Siege',
};

/** Clasele împotriva cărora o clasă face daune în plus. */
export function strongAgainst(cls: UnitClass): UnitClass[] {
  return UNIT_CLASSES.filter((d) => COUNTERS[cls][d] > 1);
}

/** Clasele care fac daune în plus acestei clase. */
export function weakAgainst(cls: UnitClass): UnitClass[] {
  return UNIT_CLASSES.filter((a) => COUNTERS[a][cls] > 1);
}

/** Textul scurt cu regulile, pentru meniu și panoul lateral. */
export const COUNTER_RULES =
  'Infantry beats cavalry, cavalry beats archers, archers beat infantry. Siege engines wreck castles but, like priests, are easy prey for cavalry.';
