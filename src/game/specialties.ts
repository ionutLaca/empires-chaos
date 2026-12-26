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
 * - `plunder`: loviturile în clădirile inamice aduc aur: `perLevel` din daune, pentru fiecare nivel de „Forged Weapons”;
 * - `unity`: cât timp cele patru upgrade-uri de la castel sunt la cel mult un nivel distanță unul de altul, fiecare costă
 *   cu `discount` mai puțin (cele ajunse la nivelul maxim nu mai contează).
 */
export type Specialty = { name: string; style: PlayStyle } & (
  | { type: 'arrowGuard'; perLevel: number }
  | { type: 'killGold'; perLevel: number }
  | { type: 'plunder'; perLevel: number }
  | { type: 'unity'; discount: number }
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
  return s?.type === 'plunder' ? s.perLevel * levels.attack : 0;
}

const isCastleUpgrade = (id: UpgradeId): id is CastleUpgradeId => UPGRADE_BY_ID[id].at === 'castle';
const CASTLE_UPGRADES = UPGRADES.map((u) => u.id).filter(isCastleUpgrade);
const maxed = (levels: CastleLevels, id: CastleUpgradeId) => levels[id] >= UPGRADE_BY_ID[id].maxLevel;

/** Upgrade-urile de la castel rămase cu mai mult de un nivel în urmă. Cât timp nu e niciunul, dacii le plătesc pe toate mai ieftin. */
function laggingUpgrades(levels: CastleLevels): CastleUpgradeId[] {
  const open = CASTLE_UPGRADES.filter((id) => !maxed(levels, id));
  const top = Math.max(...open.map((id) => levels[id]));
  return open.filter((id) => levels[id] < top - 1);
}

/** Prețul unui upgrade care pentru celelalte imperii costă `cost` (rotunjit la 5, ca toate prețurile). */
export function specialtyPrice({ specialty: s }: CivDef, levels: CastleLevels, id: UpgradeId, cost: number): number {
  if (s?.type !== 'unity' || !isCastleUpgrade(id) || laggingUpgrades(levels).length > 0) return cost;
  return Math.round((cost * (1 - s.discount)) / 5) * 5;
}

// ------------------------------------------------------------------ textele (în engleză, ca tot jocul)

const percent = (x: number) => `${Math.round(x * 100)}%`;
/** Prada, în aur la 100 de daune (mai ușor de închipuit decât un procent din daune). */
const per100 = (rate: number) => `${Math.round(rate * 100)} gold per 100 damage`;
const FORTIFY = UPGRADE_BY_ID.fortify.name;
const TRADE = UPGRADE_BY_ID.trade.name;
const WEAPONS = UPGRADE_BY_ID.attack.name;
/** „A”, „A and B”, „A, B and C”. */
const listNames = (ids: UpgradeId[]) => ids.map((id) => UPGRADE_BY_ID[id].name).join(', ').replace(/, ([^,]*)$/, ' and $1');

/** Pe scurt, pentru meniu și lobby: ce upgrade o întărește și ce aduce. */
export function specialtySummary({ specialty: s }: CivDef): string {
  switch (s?.type) {
    case 'arrowGuard':
      return `${FORTIFY} also protects your army from arrows`;
    case 'killGold':
      return `${TRADE} also bring more gold for every kill`;
    case 'plunder':
      return `${WEAPONS} also bring gold for hitting enemy buildings`;
    case 'unity':
      return `Castle upgrades cost ${percent(s.discount)} less while all four stay close in level`;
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
      return `Hitting enemy buildings brings gold: ${per100(s.perLevel)} for each level of ${WEAPONS}.`;
    case 'unity':
      return `Every castle upgrade costs ${percent(s.discount)} less while the four of them are within one level of each other (fully upgraded ones no longer count).`;
    default:
      return '';
  }
}

/** Cum se joacă imperiul ca să-i folosești specialitatea, pentru „i”-ul din meniu. */
export const STYLE_TIPS: Record<PlayStyle, string> = {
  Defense: 'Hold out, then strike back at worn-out enemies.',
  Economy: 'Get rich first, then outspend everyone.',
  Attack: 'Attack early, before the others grow strong.',
  Balance: 'Raise all four together, and none of them costs you the full price.',
};

/** Rândul de pe cardul unui upgrade de la castel: ce mai aduce el, în plus, imperiului; null dacă nu ține de specialitate. */
export function specialtyLine(civ: CivDef, levels: CastleLevels, id: UpgradeId): string | null {
  const { specialty: s } = civ;
  if (s?.type === 'arrowGuard' && id === 'fortify') return `${s.name}: ${percent(s.perLevel)} less damage from arrows`;
  if (s?.type === 'killGold' && id === 'trade') return `${s.name}: +${percent(s.perLevel)} gold for every kill`;
  if (s?.type === 'plunder' && id === 'attack') return `${s.name}: +${per100(s.perLevel)} to buildings`;
  if (s?.type === 'unity' && isCastleUpgrade(id) && !maxed(levels, id)) {
    const off = `${percent(s.discount)} off`;
    const lagging = laggingUpgrades(levels);
    if (lagging.length === 0) return `${s.name}: ${off} now`;
    return lagging.includes(id) ? `Raise this for ${off} on all four` : `${off} once the others catch up`;
  }
  return null;
}

/** Ce primește jucătorul acum de la specialitate, pentru „i”-ul de la castel; gol până cumpără upgrade-ul de care ține. */
export function specialtyNow(p: { civ: CivDef; levels: CastleLevels; stats: { specialtyGold: number } }): string {
  const soFar = `${Math.round(p.stats.specialtyGold)} gold so far`;
  const guard = 1 - arrowDamageTaken(p.civ, p.levels);
  const kill = killGoldBonus(p.civ, p.levels);
  const loot = plunderRate(p.civ, p.levels);
  if (guard > 0) return `Now: ${percent(guard)} less.`;
  if (kill > 0) return `Now: +${percent(kill)}, ${soFar}.`;
  if (loot > 0) return `Now: ${per100(loot)}, ${soFar}.`;
  const { specialty: s } = p.civ;
  if (s?.type !== 'unity') return '';
  const lagging = laggingUpgrades(p.levels);
  return lagging.length === 0 ? `Now: ${percent(s.discount)} less.` : `Now: full price, until you raise ${listNames(lagging)}.`;
}
