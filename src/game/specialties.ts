// Specialitatea fiecărui imperiu: ce primește în plus, doar el, de la upgrade-urile de la castel. Așa fiecare e cel mai bun
// la alt fel de a juca: romanii la apărare, egiptenii la economie, vikingii la atac, dacii la echilibru. Nu obligă pe
// nimeni: orice imperiu se poate juca oricum, iar calculatorul își alege stilul la întâmplare.
// Cifrele stau la fiecare civilizație, în civs.ts; efectele le aplică simularea (sim.ts).

import type { CivDef } from './civs';
import { ECONOMY, UPGRADES, UPGRADE_BY_ID, type CastleLevels, type CastleUpgradeId, type UpgradeId } from './economy';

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
const per1000 = (rate: number) => Math.round(rate * 1000);
const FORTIFY = UPGRADE_BY_ID.fortify.name;
const TRADE = UPGRADE_BY_ID.trade.name;
const WEAPONS = UPGRADE_BY_ID.attack.name;

/** Pe scurt, pentru meniu și lobby, după numele ei: ce upgrade o întărește și ce aduce. */
export function specialtySummary({ specialty: s }: CivDef): string {
  switch (s?.type) {
    case 'arrowGuard':
      return `the ${FORTIFY} upgrade also protects your army from archers and towers`;
    case 'killGold':
      return `the ${TRADE} upgrade also brings more gold for every kill`;
    case 'plunder':
      return `gold for hitting enemy buildings. ${WEAPONS} raise it, ${TRADE} lower it`;
    case 'unity':
      return 'your army hits harder as all four castle upgrades rise together';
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
      return `Hitting enemy buildings brings gold: ${per1000(s.perLevel)} gold per 1000 damage for each level your ${WEAPONS} are ahead of your ${TRADE}.`;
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
 * Rândul specialității de pe cardul unui upgrade; `loss` = upgrade-ul o slăbește. Textele sunt scurte ca să încapă pe un
 * singur rând din panou la orice nivel: un card care își schimbă înălțimea după o cumpărătură le-ar muta pe cele de sub el.
 */
export interface SpecialtyRow {
  text: string;
  loss?: boolean;
}

/**
 * Rândul de pe cardul unui upgrade de la castel: cât primește imperiul acum → cât va primi după nivelul următor (la nivelul
 * maxim, doar cât primește); null dacă upgrade-ul nu ține de specialitate. Dacii au un singur rând, deasupra cardurilor
 * (`specialtySetRow`), fiindcă la ei contează toate patru.
 */
export function specialtyRow(civ: CivDef, levels: CastleLevels, id: UpgradeId): SpecialtyRow | null {
  const { specialty: s } = civ;
  if (!s || UPGRADE_BY_ID[id].at !== 'castle') return null;
  const level = levels[id as CastleUpgradeId];
  const maxed = level >= UPGRADE_BY_ID[id].maxLevel;
  const after = { ...levels, [id]: level + 1 };
  /** „24% → 36%”: ce dă funcția acum și după nivelul următor. */
  const change = (show: (l: CastleLevels) => string) => (maxed ? show(levels) : `${show(levels)} → ${show(after)}`);
  if (s.type === 'arrowGuard' && id === 'fortify') return { text: `${s.name}: ${change((l) => percent(1 - arrowDamageTaken(civ, l)))} vs arrows` };
  if (s.type === 'killGold' && id === 'trade') return { text: `${s.name}: ${change((l) => `+${percent(killGoldBonus(civ, l))}`)} per kill` };
  if (s.type === 'plunder' && id === 'attack') {
    // Cu „Trade Routes” în față, nivelul următor încă nu aduce nimic.
    if (levels.attack < levels.trade) return { text: `${s.name}: starts at level ${levels.trade + 1}` };
    return { text: `${s.name}: ${change((l) => String(per1000(plunderRate(civ, l))))} g per 1000 damage` };
  }
  if (s.type === 'plunder' && id === 'trade' && !maxed && levels.attack > levels.trade) {
    return { text: `+${ECONOMY.incomePerTrade} gold/s, but ${s.name} ${change((l) => String(per1000(plunderRate(civ, l))))} g`, loss: true };
  }
  return null;
}

/** Rândul de deasupra cardurilor de la castel, când specialitatea ține de toate patru (la daci); altfel null. */
export function specialtySetRow(civ: CivDef, levels: CastleLevels): string | null {
  const { specialty: s } = civ;
  if (s?.type !== 'unity') return null;
  const reached = reachedByAll(levels);
  const now = `+${percent(armyDamageBonus(civ, levels))} damage`;
  if (reached >= ALL_MAXED) return `${s.name}: ${now} (max)`;
  const next = `+${percent(s.perLevel * (reached + 1))}`;
  const when = `once all four reach level ${reached + 1}`;
  return reached === 0 ? `${s.name}: ${next} damage ${when}` : `${s.name}: ${now} now, ${next} ${when}`;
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
  if (loot > 0) return `Now: ${per1000(loot)} gold per 1000 damage, ${soFar}.`;
  if (unity > 0) return `Now: +${percent(unity)}.`;
  return '';
}
