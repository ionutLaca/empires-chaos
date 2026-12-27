// Specialitatea fiecărui imperiu: ce primește în plus, doar el, de la un upgrade de la castel. Așa fiecare e cel mai bun
// la alt fel de a juca: romanii la apărare, egiptenii la economie, vikingii la atac, dacii la echilibru. Nu obligă pe
// nimeni: orice imperiu se poate juca oricum, iar calculatorul își alege stilul la întâmplare.
// Cifrele stau la fiecare civilizație, în civs.ts; efectele le aplică simularea (sim.ts).

import type { CivDef } from './civs';
import { UPGRADES, UPGRADE_BY_ID, type CastleLevels, type CastleUpgradeId, type UpgradeId } from './economy';

/** Felul de a juca la care un imperiu e cel mai bun (cuvântul de pe cardul lui din meniu). */
export type PlayStyle = 'Defense' | 'Economy' | 'Attack' | 'Balance';

/**
 * - `arrowGuard`: fiecare nivel de „Fortify Castle” micșorează cu `perLevel` daunele pe care săgețile (ale arcașilor și
 *   ale turnurilor) le fac armatei;
 * - `killGold`: fiecare nivel de „Trade Routes” mărește cu `perLevel` aurul primit pentru unitățile inamice ucise;
 * - `plunder`: loviturile în clădirile inamice aduc aur: `perLevel` din daune, pentru fiecare nivel de „Forged Weapons” de
 *   peste „Trade Routes” (ori pradă, ori comerț: altfel prada îi ajuta mai mult pe cei care strâng aur decât pe cei care atacă);
 * - `unity`: toată armata face cu `perLevel` mai multe daune pentru fiecare nivel la care au ajuns toate cele patru
 *   upgrade-uri de la castel (contează cel mai mic dintre ele).
 */
export type Specialty = { name: string; style: PlayStyle } & (
  | { type: 'arrowGuard'; perLevel: number }
  | { type: 'killGold'; perLevel: number }
  | { type: 'plunder'; perLevel: number }
  | { type: 'unity'; perLevel: number }
);

// ------------------------------------------------------------------ efectele (le folosesc și simularea, și textele)

/** Cât din daunele unei săgeți ajung la armata imperiului (1 = toate, la imperiile fără scuturi mari). */
export function arrowDamageTaken({ specialty: s }: CivDef, levels: CastleLevels): number {
  return s?.type === 'arrowGuard' ? 1 - s.perLevel * levels.fortify : 1;
}

/** Cu cât crește aurul primit pentru fiecare unitate inamică ucisă (0.1 = +10%). */
export function killGoldBonus({ specialty: s }: CivDef, levels: CastleLevels): number {
  return s?.type === 'killGold' ? s.perLevel * levels.trade : 0;
}

/** Cât aur aduce fiecare punct de viață luat unei clădiri inamice. */
export function plunderRate({ specialty: s }: CivDef, levels: CastleLevels): number {
  return s?.type === 'plunder' ? s.perLevel * Math.max(0, levels.attack - levels.trade) : 0;
}

/** Upgrade-urile de la castel, cele care trebuie să crească împreună la daci. */
const CASTLE_UPGRADES = UPGRADES.map((u) => u.id).filter((id): id is CastleUpgradeId => UPGRADE_BY_ID[id].at === 'castle');
/** Până la ce nivel pot ajunge toate: cât are cel mai scurt dintre ele. */
const ALL_MAXED = Math.min(...CASTLE_UPGRADES.map((id) => UPGRADE_BY_ID[id].maxLevel));
/** Nivelul la care au ajuns toate upgrade-urile de la castel. */
const reachedByAll = (levels: CastleLevels) => Math.min(...CASTLE_UPGRADES.map((id) => levels[id]));

/** Cu cât mai multe daune face toată armata (0.1 = +10%, ca un nivel de „Forged Weapons”). */
export function armyDamageBonus({ specialty: s }: CivDef, levels: CastleLevels): number {
  return s?.type === 'unity' ? s.perLevel * reachedByAll(levels) : 0;
}

// ------------------------------------------------------------------ textele (în engleză, ca tot jocul)

const percent = (x: number) => `${Math.round(x * 100)}%`;
/** Prada, în aur la 1000 de daune (cam cât are un turn; mai ușor de închipuit decât un procent din daune). */
const per1000 = (rate: number) => `${Math.round(rate * 1000)} gold per 1000 damage`;
const FORTIFY = UPGRADE_BY_ID.fortify.name;
const TRADE = UPGRADE_BY_ID.trade.name;
const WEAPONS = UPGRADE_BY_ID.attack.name;

/** Pe scurt, pentru meniu și lobby: ce upgrade o întărește și ce aduce. */
export function specialtySummary({ specialty: s }: CivDef): string {
  switch (s?.type) {
    case 'arrowGuard':
      return `${FORTIFY} also protects your army from arrows`;
    case 'killGold':
      return `${TRADE} also bring more gold for every kill`;
    case 'plunder':
      return `Hitting enemy buildings brings gold: more with ${WEAPONS}, less with ${TRADE}`;
    case 'unity':
      return 'Your army hits harder as all four castle upgrades rise together';
    default:
      return '';
  }
}

/** Regula întreagă, cu cifre, pentru „i”. */
export function describeSpecialty({ specialty: s }: CivDef): string {
  switch (s?.type) {
    case 'arrowGuard':
      return `Each level of ${FORTIFY} also cuts the damage your whole army takes from arrows (archers and towers) by ${percent(s.perLevel)}.`;
    case 'killGold':
      return `Each level of ${TRADE} also brings ${percent(s.perLevel)} more gold for every enemy unit you kill.`;
    case 'plunder':
      return `Hitting enemy buildings brings gold: ${per1000(s.perLevel)} for each level of ${WEAPONS} above your ${TRADE}.`;
    case 'unity':
      return `Your whole army deals ${percent(s.perLevel)} more damage for each level that all four castle upgrades have reached.`;
    default:
      return '';
  }
}

/** Cum se joacă imperiul ca să-i folosești specialitatea, pentru „i”-ul din meniu. */
export const STYLE_TIPS: Record<PlayStyle, string> = {
  Defense: 'Hold out, then strike back at worn-out enemies.',
  Economy: 'Get rich first, then outspend everyone.',
  Attack: 'Raid instead of trading, before the others grow strong.',
  Balance: 'Raise all four together: the lowest one sets your bonus.',
};

/**
 * Rândul de pe cardul unui upgrade de la castel: ce mai aduce imperiului nivelul următor sau, dacă de aici nu mai crește,
 * cât a adus cu totul; null dacă upgrade-ul nu ține de specialitate.
 */
export function specialtyLine(civ: CivDef, levels: CastleLevels, id: UpgradeId): string | null {
  const { specialty: s } = civ;
  const maxed = levels[id as CastleUpgradeId] >= UPGRADE_BY_ID[id].maxLevel;
  if (s?.type === 'arrowGuard' && id === 'fortify') {
    return maxed ? `${s.name}: ${percent(1 - arrowDamageTaken(civ, levels))} less damage from arrows (max)` : `${s.name}: ${percent(s.perLevel)} less damage from arrows`;
  }
  if (s?.type === 'killGold' && id === 'trade') {
    return maxed ? `${s.name}: +${percent(killGoldBonus(civ, levels))} gold for every kill (max)` : `${s.name}: +${percent(s.perLevel)} gold for every kill`;
  }
  if (s?.type === 'plunder' && id === 'attack') {
    if (maxed) return `${s.name}: ${per1000(plunderRate(civ, levels))} to buildings`;
    // Cu „Trade Routes” în față, nivelul următor încă nu aduce nimic.
    if (levels.attack < levels.trade) return `${s.name}: starts at level ${levels.trade + 1}, above your ${TRADE}`;
    return `${s.name}: +${per1000(s.perLevel)} to buildings`;
  }
  if (s?.type === 'plunder' && id === 'trade') {
    return !maxed && levels.attack > levels.trade ? `${s.name}: -${per1000(s.perLevel)} to buildings` : null;
  }
  if (s?.type === 'unity' && UPGRADE_BY_ID[id].at === 'castle') {
    // Doar pe cele rămase în urmă: ele țin bonusul pe loc.
    const reached = reachedByAll(levels);
    if (levels[id as CastleUpgradeId] > reached) return null;
    if (reached < ALL_MAXED) return `${s.name}: +${percent(s.perLevel)} damage once all four reach level ${reached + 1}`;
    return `${s.name}: +${percent(armyDamageBonus(civ, levels))} damage (max)`;
  }
  return null;
}

/** Ce primește jucătorul acum de la specialitate, pentru „i”-ul de la castel; gol până cumpără upgrade-ul de care ține. */
export function specialtyNow(p: { civ: CivDef; levels: CastleLevels; stats: { specialtyGold: number } }): string {
  const soFar = `${Math.round(p.stats.specialtyGold)} gold so far`;
  const guard = 1 - arrowDamageTaken(p.civ, p.levels);
  const kill = killGoldBonus(p.civ, p.levels);
  const loot = plunderRate(p.civ, p.levels);
  const unity = armyDamageBonus(p.civ, p.levels);
  if (guard > 0) return `Now: ${percent(guard)} less.`;
  if (kill > 0) return `Now: +${percent(kill)}, ${soFar}.`;
  if (loot > 0) return `Now: ${per1000(loot)}, ${soFar}.`;
  if (unity > 0) return `Now: +${percent(unity)}.`;
  return '';
}
