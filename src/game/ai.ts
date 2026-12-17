// Calculatorul: ce cumpără fiecare imperiu controlat de el.
// Are un plan de joc (ordinea cumpărăturilor, după personalitate), se apără când e atacat
// și, la Conscription, recrutează ce bate armata inamicilor (după tabelul de counter-e).
// Nu trișează: are același aur, aceleași prețuri și aceleași unități ca jucătorul uman.

import type { UnitClass } from './civs';
import { WAVE_INTERVAL } from './config';
import { COUNTERS, UNIT_CLASSES } from './counters';
import { UPGRADE_BY_ID, type UpgradeId } from './economy';
import type { Rng } from './rng';
import type { Simulation } from './sim';

export type Personality = 'aggressive' | 'defensive' | 'economic' | 'balanced';
export const PERSONALITIES: Personality[] = ['aggressive', 'defensive', 'economic', 'balanced'];

/**
 * Ce poate cumpăra calculatorul: un upgrade sau „levy” (Conscription: alege pe loc infanterie sau arcași).
 * Abilitățile (Castle Wrath, Reinforcements) sunt gratuite și le folosește separat, când sunt gata.
 */
export type AiAction = Exclude<UpgradeId, 'levyMelee' | 'levyRanged'> | 'levy';

/** Deschiderea: ce cumpără, în ordine, la începutul meciului. Fiecare pas e încă un nivel. */
const OPENINGS: Record<Personality, AiAction[]> = {
  aggressive: ['attack', 'levy', 'attack', 'tier', 'levy', 'armor', 'attack', 'levy', 'tier', 'attack', 'armor'],
  defensive: ['armor', 'fortify', 'attack', 'armor', 'tier', 'trade', 'fortify', 'armor', 'attack', 'levy', 'tier', 'fortify'],
  economic: ['trade', 'trade', 'attack', 'armor', 'tier', 'trade', 'levy', 'trade', 'attack', 'armor', 'tier', 'trade'],
  balanced: ['attack', 'armor', 'trade', 'tier', 'levy', 'attack', 'armor', 'trade', 'levy', 'tier', 'attack', 'armor'],
};

/** După deschidere, cumpără pe rând din lista asta, la nesfârșit (sare peste ce e deja la nivel maxim). */
const LATE_GAME: Record<Personality, AiAction[]> = {
  aggressive: ['attack', 'levy', 'armor', 'attack', 'fortify'],
  defensive: ['armor', 'fortify', 'attack', 'levy', 'armor'],
  economic: ['trade', 'attack', 'armor', 'levy', 'fortify'],
  balanced: ['attack', 'armor', 'levy', 'fortify'],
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
/** Câți inamici în zona abilității castelului merită o folosire (sau mai puțini, dacă cetatea pierde viață). */
const WRATH_ENEMIES = 12;
const WRATH_ENEMIES_HURT = 6;
/** Fără pericol, cheamă valul în plus imediat după un val normal (în atâtea secunde), ca să atace împreună. */
const REINFORCE_WITH_WAVE = 1.5;

export const ACTION_NAMES: Record<AiAction, string> = {
  attack: UPGRADE_BY_ID.attack.name,
  armor: UPGRADE_BY_ID.armor.name,
  tier: UPGRADE_BY_ID.tier.name,
  levy: UPGRADE_BY_ID.levyMelee.name,
  fortify: UPGRADE_BY_ID.fortify.name,
  trade: UPGRADE_BY_ID.trade.name,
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
    if (sim.time < this.nextThink) return;
    this.nextThink = sim.time + THINK_INTERVAL;
    if (!sim.players[this.slot].castle.alive) return;

    const danger = this.assessDanger(sim);
    this.useWrath(sim, danger.hpLost);
    this.useReinforcements(sim, danger.enemiesNear);
    this.defending = danger.underAttack && sim.time >= this.defenseReadyAt;
    if (this.defending) {
      // Apărarea are prioritate: strânge aur doar pentru ea, până o cumpără sau trece pericolul.
      this.goal = this.defenseAction(sim, danger.hpLost);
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
   * Abilitatea castelului („Castle Wrath”) se reîncarcă greu, așa că o păstrează pentru un atac mare:
   * multe unități inamice lângă cetate, sau mai puține dacă deja îi dărâmă turnurile sau castelul.
   */
  private useWrath(sim: Simulation, hpLost: number): void {
    if (sim.wrathCooldown(this.slot) !== 0) return;
    const enemies = sim.enemiesInWrathZone(this.slot);
    if (enemies >= WRATH_ENEMIES || (enemies >= WRATH_ENEMIES_HURT && hpLost >= HP_LOSS_ALARM)) sim.castWrath(this.slot);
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

  private defenseAction(sim: Simulation, hpLost: number): AiAction | null {
    const c = sim.players[this.slot].castle;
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
    if (a === 'levy') return sim.upgradeCost(this.slot, 'levyMelee') !== null;
    return sim.upgradeCost(this.slot, a) !== null;
  }

  private tryBuy(sim: Simulation, a: AiAction): boolean {
    if (a === 'levy') return sim.buy(this.slot, this.chooseLevy(sim));
    return sim.buy(this.slot, a);
  }
}
