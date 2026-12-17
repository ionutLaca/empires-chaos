// Calculatorul: ce cumpără fiecare imperiu controlat de el.
// Are un plan de joc (ordinea cumpărăturilor, după personalitate), se apără când e atacat
// și, la Conscription, recrutează ce bate armata inamicilor (după tabelul de counter-e).
// Nu trișează: are același aur, aceleași prețuri și aceleași unități ca jucătorul uman.

import type { UnitClass } from './civs';
import { CASTLE_WRATH, WAVE_INTERVAL } from './config';
import type { FormationPick } from './formations';
import { COUNTERS, UNIT_CLASSES } from './counters';
import { UPGRADE_BY_ID, type UpgradeId } from './economy';
import { CASTLE_POS, NODES, laneRoute, laneTargets } from './map';
import type { Rng } from './rng';
import type { Simulation } from './sim';

export type Personality = 'aggressive' | 'defensive' | 'economic' | 'balanced';
export const PERSONALITIES: Personality[] = ['aggressive', 'defensive', 'economic', 'balanced'];

/**
 * Ce poate cumpăra calculatorul: un upgrade, „levy” (Conscription: alege pe loc infanterie sau arcași) sau eroul.
 * Abilitățile (Castle Wrath, Reinforcements) sunt gratuite și le folosește separat, când sunt gata.
 */
export type AiAction = Exclude<UpgradeId, 'levyMelee' | 'levyRanged'> | 'levy' | 'hero';

/** Deschiderea: ce cumpără, în ordine, la începutul meciului. Fiecare pas e încă un nivel. */
const OPENINGS: Record<Personality, AiAction[]> = {
  aggressive: ['attack', 'levy', 'attack', 'tier', 'hero', 'levy', 'armor', 'attack', 'levy', 'tier', 'attack', 'armor'],
  defensive: ['armor', 'fortify', 'attack', 'armor', 'tier', 'trade', 'hero', 'fortify', 'armor', 'attack', 'levy', 'tier', 'fortify'],
  economic: ['trade', 'trade', 'attack', 'armor', 'tier', 'trade', 'hero', 'levy', 'trade', 'attack', 'armor', 'tier', 'trade'],
  balanced: ['attack', 'armor', 'trade', 'tier', 'hero', 'levy', 'attack', 'armor', 'trade', 'levy', 'tier', 'attack', 'armor'],
};

/** După deschidere, cumpără pe rând din lista asta, la nesfârșit (sare peste ce e deja la nivel maxim). */
const LATE_GAME: Record<Personality, AiAction[]> = {
  aggressive: ['attack', 'hero', 'levy', 'armor', 'attack', 'fortify'],
  defensive: ['armor', 'fortify', 'hero', 'attack', 'levy', 'armor'],
  economic: ['trade', 'attack', 'hero', 'armor', 'levy', 'fortify'],
  balanced: ['attack', 'armor', 'hero', 'levy', 'fortify'],
};

const THINK_INTERVAL = 1;
/** Inamicii mai aproape de atât de castel înseamnă că baza e atacată. */
const DANGER_RADIUS = 300;
const DANGER_UNITS = 8;
/** Câți inamici lângă castel justifică un val în plus pe loc, pentru apărare. */
const DANGER_REINFORCE = 12;
/** Câtă viață poate pierde castelul în ultimele HP_WINDOW secunde până devine îngrijorător. */
const HP_WINDOW = 10;
const HP_LOSS_ALARM = 0.05;
/**
 * După o cumpărătură pentru apărare, calculatorul revine la plan cel puțin atâtea secunde.
 * Altfel, cum fiecare castel e atacat des (trei culoare duc spre el), n-ar mai cumpăra decât apărare.
 */
const DEFENSE_COOLDOWN = 15;
/** Câți inamici în zona abilității castelului merită o folosire. */
const WRATH_ENEMIES = 12;
/** Cu mai puțini inamici, o folosește doar ca să nu piardă un turn sau castelul. */
const WRATH_ENEMIES_SAVE = 3;
/** Cât de des verifică momentul pentru Castle Wrath (mai des decât restul deciziilor, ca să nu-l scape). */
const WRATH_CHECK = 0.25;
/** Pe câte secunde măsoară cât de repede pierde viață fiecare clădire. */
const WRATH_DPS_WINDOW = 2;
/** Folosește abilitatea dacă un turn sau castelul ar cădea în mai puțin de atâtea secunde. */
const WRATH_SAFETY = 3;
/** Sau dacă o clădire lovită a coborât sub atâta din viața maximă. */
const WRATH_LOW_HP = 0.2;
/** Cât mai așteaptă, cel mult, să vină și alți inamici după ce zona are destui. */
const WRATH_MAX_WAIT = 8;
/** Inamicii aflați la cel mult atâta în afara zonei, în drum spre baza lui, ajung curând în ea. */
const WRATH_INCOMING = 220;
/** Fără pericol, cheamă valul în plus imediat după un val normal (în atâtea secunde), ca să atace împreună. */
const REINFORCE_WITH_WAVE = 1.5;

export const ACTION_NAMES: Record<AiAction, string> = {
  attack: UPGRADE_BY_ID.attack.name,
  armor: UPGRADE_BY_ID.armor.name,
  tier: UPGRADE_BY_ID.tier.name,
  levy: UPGRADE_BY_ID.levyMelee.name,
  fortify: UPGRADE_BY_ID.fortify.name,
  trade: UPGRADE_BY_ID.trade.name,
  hero: 'Hero',
};

const FORMATION_BY_PERSONALITY: Record<Personality, FormationPick> = {
  aggressive: 'wedge',
  defensive: 'shieldWall',
  balanced: 'line',
  economic: 'gold',
};

export class AiPlayer {
  /** Ce vrea să cumpere acum (pentru panoul din modul spectator). */
  goal: AiAction | null = null;
  /** True cât timp baza e atacată și calculatorul cumpără doar pentru apărare. */
  defending = false;
  private readonly opening: AiAction[];
  private step = 0;
  private lateStep = 0;
  private nextThink = 0;
  private defenseReadyAt = 0;
  private readonly hpHistory: { t: number; hp: number }[] = [];
  private nextWrathCheck = 0;
  /** Viața fiecărei clădiri (castelul, apoi turnurile), în ultimele WRATH_DPS_WINDOW secunde. */
  private readonly buildingHp: { t: number; hp: number[] }[] = [];
  /** De când are zona destui inamici cât să merite abilitatea (null = încă nu are). */
  private wrathWaitSince: number | null = null;
  /** Câți inamici erau în zonă la verificarea trecută. */
  private wrathLastCount = 0;

  constructor(
    readonly slot: number,
    readonly personality: Personality,
    rng: Rng,
  ) {
    // Mici variații în ordinea deschiderii, ca meciurile să nu fie identice.
    this.opening = OPENINGS[personality].slice();
    for (let i = 0; i + 1 < this.opening.length; i++) {
      if (rng.next() < 0.25) [this.opening[i], this.opening[i + 1]] = [this.opening[i + 1], this.opening[i]];
    }
  }

  update(sim: Simulation): void {
    if (sim.time >= this.nextWrathCheck && sim.players[this.slot].castle.alive) {
      this.nextWrathCheck = sim.time + WRATH_CHECK;
      this.useWrath(sim);
    }
    if (sim.time < this.nextThink) return;
    this.nextThink = sim.time + THINK_INTERVAL;
    if (!sim.players[this.slot].castle.alive) return;

    const danger = this.assessDanger(sim);
    this.useReinforcements(sim, danger.enemiesNear);
    this.defending = danger.underAttack && sim.time >= this.defenseReadyAt;
    if (this.defending) {
      // Apărarea are prioritate: strânge aur doar pentru ea, până o cumpără sau trece pericolul.
      this.goal = this.defenseAction(sim, danger.enemiesNear, danger.hpLost);
      if (this.goal && this.tryBuy(sim, this.goal)) this.defenseReadyAt = sim.time + DEFENSE_COOLDOWN;
      if (this.goal) return;
    }

    this.goal = this.planAction(sim);
    if (this.goal && this.tryBuy(sim, this.goal)) {
      if (this.step < this.opening.length) this.step++;
      else this.lateStep++;
    }
  }

  /**
   * Abilitatea castelului („Castle Wrath”) se reîncarcă greu, așa că o păstrează pentru un atac mare și,
   * când îl vede venind, așteaptă să intre cât mai mulți inamici în zonă: cât timp mai sosesc alții
   * (numărul crește sau sunt încă pe drum, aproape), până la WRATH_MAX_WAIT secunde.
   * Nu așteaptă niciodată cu prețul unei clădiri: dacă un turn sau castelul ar cădea în câteva secunde,
   * o folosește pe loc, chiar și pe câțiva inamici.
   */
  private useWrath(sim: Simulation): void {
    const threat = this.buildingThreat(sim);
    if (sim.wrathCooldown(this.slot) !== 0) {
      this.wrathWaitSince = null;
      return;
    }
    let inZone = 0;
    let incoming = 0;
    const c = sim.players[this.slot].castle;
    const reach = CASTLE_WRATH.laneReach + WRATH_INCOMING;
    for (const u of sim.units) {
      if (!u.alive || u.owner === this.slot) continue;
      if (sim.inWrathZone(this.slot, u)) inZone++;
      else if (u.targetBase === this.slot && Math.hypot(u.x - c.x, u.y - c.y) <= reach) incoming++;
    }
    const growing = inZone > this.wrathLastCount;
    this.wrathLastCount = inZone;

    if (threat && inZone >= WRATH_ENEMIES_SAVE) {
      sim.castWrath(this.slot);
      return;
    }
    if (inZone < WRATH_ENEMIES) {
      this.wrathWaitSince = null;
      return;
    }
    this.wrathWaitSince ??= sim.time;
    const moreComing = growing || incoming >= Math.max(3, inZone * 0.25);
    if (!moreComing || sim.time - this.wrathWaitSince >= WRATH_MAX_WAIT) sim.castWrath(this.slot);
  }

  /**
   * True dacă un turn sau castelul e pe cale să cadă: la ritmul în care pierde viață acum
   * ar ajunge la zero în mai puțin de WRATH_SAFETY secunde, sau e lovit și are deja viața foarte mică.
   */
  private buildingThreat(sim: Simulation): boolean {
    const p = sim.players[this.slot];
    const buildings = [p.castle, ...p.towers];
    this.buildingHp.push({ t: sim.time, hp: buildings.map((b) => (b.alive ? b.hp : 0)) });
    while (this.buildingHp.length > 1 && this.buildingHp[0].t < sim.time - WRATH_DPS_WINDOW) this.buildingHp.shift();
    const first = this.buildingHp[0];
    const span = sim.time - first.t;
    if (span <= 0) return false;
    return buildings.some((b, i) => {
      if (!b.alive) return false;
      const lost = first.hp[i] - b.hp;
      if (lost <= 0) return false;
      return b.hp < b.maxHp * WRATH_LOW_HP || b.hp / (lost / span) < WRATH_SAFETY;
    });
  }

  /**
   * „Reinforcements” e gratuit și se reîncarcă repede: îl cheamă pe loc când are mulți inamici lângă castel,
   * altfel imediat după un val normal, ca cele două valuri să atace împreună.
   */
  private useReinforcements(sim: Simulation, enemiesNear: number): void {
    if (sim.reinforceCooldown(this.slot) !== 0) return;
    const sinceWave = sim.time - (sim.nextWaveAt - WAVE_INTERVAL);
    if (enemiesNear >= DANGER_REINFORCE || (sim.wave > 0 && sinceWave <= REINFORCE_WITH_WAVE)) sim.callReinforcements(this.slot);
  }

  /**
   * Ce alege la evenimentul formațiilor, după personalitate: agresivul pana, defensivul zidul de scuturi,
   * echilibratul linia de bătaie, iar cel economic ia aurul.
   */
  chooseFormation(): FormationPick {
    return FORMATION_BY_PERSONALITY[this.personality];
  }

  /**
   * Ce recrutează cu Conscription: unitatea care bate cel mai bine armata inamicilor
   * (contează dublu cei care vin spre baza lui). Fără un răspuns clar, păstrează un amestec:
   * doi pedestrași la un arcaș.
   */
  chooseLevy(sim: Simulation): 'levyMelee' | 'levyRanged' {
    const me = sim.players[this.slot];
    const seen: Record<UnitClass, number> = { infantry: 0, archer: 0, cavalry: 0, siege: 0 };
    let total = 0;
    for (const u of sim.units) {
      if (u.owner === this.slot || !u.alive) continue;
      const w = u.targetBase === this.slot ? 2 : 1;
      seen[u.stats.unitClass] += w;
      total += w;
    }
    const score = (cls: UnitClass) => UNIT_CLASSES.reduce((s, e) => s + seen[e] * (COUNTERS[cls][e] - COUNTERS[e][cls]), 0);
    const melee = score(me.civ.units.melee.unitClass);
    const ranged = score(me.civ.units.ranged.unitClass);
    if (Math.abs(melee - ranged) <= 0.1 * total + 0.5) {
      return me.levels.levyMelee < 2 * (me.levels.levyRanged + 1) ? 'levyMelee' : 'levyRanged';
    }
    return melee > ranged ? 'levyMelee' : 'levyRanged';
  }

  /**
   * Culoarul pe care trimite eroul: dacă baza e asediată, culoarul de unde vin cei mai mulți inamici;
   * altfel, spre inamicul cu cetatea cea mai slăbită (eroul ajută la dărâmat turnurile și castelul).
   */
  chooseHeroLane(sim: Simulation): number {
    const lanes = laneTargets(this.slot);
    const home = CASTLE_POS[this.slot];
    const near = lanes.map(() => 0);
    for (const u of sim.units) {
      if (u.owner === this.slot || !u.alive || Math.hypot(u.x - home.x, u.y - home.y) > DANGER_RADIUS) continue;
      // Culoarul care pleacă din cetate în direcția din care vine inamicul.
      let best = 0;
      let bestDot = -Infinity;
      lanes.forEach((t, i) => {
        const to = NODES[laneRoute(this.slot, t)[1]];
        const dx = to.x - home.x;
        const dy = to.y - home.y;
        const dot = ((u.x - home.x) * dx + (u.y - home.y) * dy) / (Math.hypot(dx, dy) * (Math.hypot(u.x - home.x, u.y - home.y) || 1));
        if (dot > bestDot) {
          bestDot = dot;
          best = i;
        }
      });
      near[best]++;
    }
    const busiest = near.indexOf(Math.max(...near));
    if (near[busiest] >= DANGER_UNITS) return lanes[busiest];
    let pick = lanes[0];
    let weakest = Infinity;
    const defenses = sim.snapshot().players;
    for (const t of lanes) {
      if (!sim.players[t].castle.alive) continue;
      if (defenses[t].defenses < weakest) {
        weakest = defenses[t].defenses;
        pick = t;
      }
    }
    return pick;
  }

  /** Câți inamici sunt lângă castel și câtă viață (din viața maximă) a pierdut castelul în ultimele secunde. */
  private assessDanger(sim: Simulation): { underAttack: boolean; enemiesNear: number; hpLost: number } {
    const c = sim.players[this.slot].castle;
    let enemiesNear = 0;
    for (const u of sim.units) {
      if (u.owner !== this.slot && u.alive && Math.hypot(u.x - c.x, u.y - c.y) < DANGER_RADIUS) enemiesNear++;
    }
    // Viața cetății: castelul plus turnurile (inamicii lovesc întâi turnurile).
    const towers = sim.players[this.slot].towers;
    const hp = c.hp + towers.reduce((s, t) => s + Math.max(0, t.hp), 0);
    const maxHp = c.maxHp + towers.reduce((s, t) => s + t.maxHp, 0);
    this.hpHistory.push({ t: sim.time, hp });
    while (this.hpHistory.length > 0 && this.hpHistory[0].t < sim.time - HP_WINDOW) this.hpHistory.shift();
    const peak = Math.max(...this.hpHistory.map((h) => h.hp));
    const hpLost = Math.max(0, peak - hp) / maxHp;
    return { underAttack: enemiesNear >= DANGER_UNITS || hpLost >= HP_LOSS_ALARM, enemiesNear, hpLost };
  }

  private defenseAction(sim: Simulation, enemiesNear: number, hpLost: number): AiAction | null {
    const c = sim.players[this.slot].castle;
    // Un atac mare: eroul iese din castel și se bate întâi cu cei care asediază cetatea.
    const hero = sim.heroCost(this.slot);
    if (enemiesNear >= DANGER_REINFORCE && hero !== null && sim.players[this.slot].gold >= hero) return 'hero';
    if ((c.hp / c.maxHp < 0.85 || hpLost >= HP_LOSS_ALARM) && this.available(sim, 'fortify')) return 'fortify';
    if (this.available(sim, 'armor')) return 'armor';
    if (this.available(sim, 'levy')) return 'levy';
    return null;
  }

  /** Pasul curent din plan: întâi deschiderea, apoi lista de joc târziu, la rând. */
  private planAction(sim: Simulation): AiAction | null {
    while (this.step < this.opening.length) {
      const a = this.opening[this.step];
      if (this.available(sim, a)) return a;
      this.step++;
    }
    const loop = LATE_GAME[this.personality];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[(this.lateStep + i) % loop.length];
      if (this.available(sim, a)) {
        this.lateStep += i;
        return a;
      }
    }
    return null;
  }

  private available(sim: Simulation, a: AiAction): boolean {
    if (a === 'hero') return sim.heroCost(this.slot) !== null;
    if (a === 'levy') return sim.upgradeCost(this.slot, 'levyMelee') !== null;
    return sim.upgradeCost(this.slot, a) !== null;
  }

  private tryBuy(sim: Simulation, a: AiAction): boolean {
    if (a === 'hero') return sim.buyHero(this.slot, this.chooseHeroLane(sim));
    if (a === 'levy') return sim.buy(this.slot, this.chooseLevy(sim));
    return sim.buy(this.slot, a);
  }
}
