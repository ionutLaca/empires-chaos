// Calculatorul: ce cumpără fiecare imperiu controlat de el.
// Are un plan de joc (ordinea cumpărăturilor, după personalitate) și se apără când e atacat.
// Nu trișează: are același aur, aceleași prețuri și aceleași unități ca jucătorul uman.

import { HERO_INDEXES, type HeroIndex } from './civs';
import { CASTLE_WRATH, WAVE_INTERVAL } from './config';
import { FORMATION_EVENT, type FormationPick } from './formations';
import { UPGRADES, UPGRADE_BY_ID, isBarracksUpgrade, type BarracksUpgradeId, type UpgradeId } from './economy';
import { CASTLE_POS, NODES, laneRoute, laneTargets } from './map';
import type { Rng } from './rng';
import type { Simulation } from './sim';

export type Personality = 'aggressive' | 'defensive' | 'economic' | 'balanced';
export const PERSONALITIES: Personality[] = ['aggressive', 'defensive', 'economic', 'balanced'];

/**
 * Ce cumpără calculatorul după plan: un upgrade sau un erou (pe care dintre cei doi, vezi heroToBuy). Conscription („levy”) aduce soldații într-o ordine fixă,
 * ca la jucător; cât e blocat (așteaptă tier-ul barăcii), calculatorul trece la următorul pas din plan.
 * Abilitățile (Castle Wrath, Reinforcements) sunt gratuite și le folosește separat, când sunt gata.
 */
type PlanAction = UpgradeId | 'hero';
/** Tot ce poate cumpăra: și reclădirea unei barăci distruse, care trece înaintea planului. */
export type AiAction = PlanAction | 'rebuild';

/**
 * Deschiderea: ce cumpără, în ordine, la începutul meciului. Fiecare pas e încă un nivel; la upgrade-urile barăcilor
 * („tier”, „levy”), un pas înseamnă câte un nivel la fiecare baracă în picioare.
 * Planurile sunt alese din meciuri între calculatoare, ca fiecare stil să câștige cam la fel de des: fiecare se apleacă
 * spre stilul lui, dar cumpără și restul (cine merge pe un singur lucru pierde), iar eroul vine pe la mijloc (cumpărat
 * printre primele, lasă armata fără upgrade-uri). Și cel economic ia „Fortify Castle”: fără el își pierdea barăcile
 * înainte să apuce să cheltuiască aurul strâns. Cel agresiv nu îl ia: cu el, romanii ar avea scuturile lor mari și la
 * atac, deși imperiul lor trebuie să fie cel mai bun la apărare.
 */
const OPENINGS: Record<Personality, PlanAction[]> = {
  aggressive: ['attack', 'tier', 'levy', 'attack', 'trade', 'tier', 'armor', 'attack', 'hero', 'levy', 'armor', 'attack', 'levy', 'armor', 'attack', 'levy'],
  defensive: [
    'fortify', 'trade', 'levy', 'armor', 'tier', 'fortify', 'attack', 'levy', 'armor', 'fortify',
    'tier', 'hero', 'attack', 'levy', 'armor', 'fortify', 'attack', 'trade', 'levy',
  ],
  economic: [
    'trade', 'trade', 'levy', 'tier', 'attack', 'armor', 'trade', 'fortify', 'levy',
    'tier', 'hero', 'attack', 'fortify', 'armor', 'trade', 'levy', 'attack',
  ],
  balanced: [
    'attack', 'armor', 'trade', 'levy', 'fortify', 'tier', 'hero', 'levy', 'tier', 'attack',
    'armor', 'trade', 'fortify', 'levy', 'attack', 'armor', 'trade', 'levy', 'fortify',
  ],
};

/** După deschidere, cumpără pe rând din lista asta, la nesfârșit (sare peste ce e deja la nivel maxim). */
const LATE_GAME: Record<Personality, PlanAction[]> = {
  aggressive: ['tier', 'attack', 'armor', 'levy', 'hero', 'attack', 'levy'],
  defensive: ['tier', 'armor', 'attack', 'levy', 'fortify', 'hero', 'armor', 'attack', 'levy'],
  economic: ['tier', 'attack', 'armor', 'levy', 'fortify', 'trade', 'hero', 'attack', 'levy'],
  balanced: ['tier', 'attack', 'armor', 'trade', 'fortify', 'levy', 'hero', 'levy'],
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
/** Cu mai puțini inamici, o folosește doar ca să nu piardă o clădire. */
const WRATH_ENEMIES_SAVE = 3;
/** Cât de des verifică momentul pentru Castle Wrath (mai des decât restul deciziilor, ca să nu-l scape). */
const WRATH_CHECK = 0.25;
/** Pe câte secunde măsoară cât de repede pierde viață fiecare clădire. */
const WRATH_DPS_WINDOW = 2;
/** Folosește abilitatea dacă o clădire ar cădea în mai puțin de atâtea secunde. */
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
  levy: UPGRADE_BY_ID.levy.name,
  fortify: UPGRADE_BY_ID.fortify.name,
  trade: UPGRADE_BY_ID.trade.name,
  hero: 'Hero',
  rebuild: 'Rebuild Barracks',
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
  /** Baraca la care cumpără (baza spre care duce culoarul ei); null dacă ce vrea nu ține de o baracă. */
  goalLane: number | null = null;
  /** True cât timp baza e atacată și calculatorul cumpără doar pentru apărare. */
  defending = false;
  private readonly opening: PlanAction[];
  private step = 0;
  private lateStep = 0;
  /** La pasul curent din plan, la câte barăci a cumpărat deja upgrade-ul. */
  private barracksDone = 0;
  private nextThink = 0;
  private defenseReadyAt = 0;
  private readonly hpHistory: { t: number; hp: number }[] = [];
  private nextWrathCheck = 0;
  /** Viața fiecărei clădiri (castelul, turnurile, barăcile), în ultimele WRATH_DPS_WINDOW secunde. */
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
      const action = this.defenseAction(sim, danger.enemiesNear, danger.hpLost);
      if (action) {
        this.goal = action;
        if (this.tryBuy(sim, action)) this.defenseReadyAt = sim.time + DEFENSE_COOLDOWN;
        return;
      }
    }

    // O baracă distrusă înseamnă un culoar cu valuri rare și un castel descoperit: o reclădește înaintea planului. Sub
    // asediu se apără întâi: reclădirea durează, iar castelul ar putea cădea până e gata.
    const ruined = laneTargets(this.slot).find((l) => sim.rebuildCost(this.slot, l) !== null);
    if (ruined !== undefined) {
      this.goal = 'rebuild';
      this.goalLane = ruined;
      sim.rebuild(this.slot, ruined);
      return;
    }

    const action = this.planAction(sim);
    this.goal = action;
    if (!action || !this.tryBuy(sim, action)) return;
    // La upgrade-urile barăcilor, pasul e gata când a cumpărat la fiecare baracă în picioare.
    if (action !== 'hero' && isBarracksUpgrade(action) && ++this.barracksDone < sim.barracksAlive(this.slot)) return;
    this.barracksDone = 0;
    if (this.step < this.opening.length) this.step++;
    else this.lateStep++;
  }

  /**
   * Abilitatea castelului („Castle Wrath”) se reîncarcă greu, așa că o păstrează pentru un atac mare și,
   * când îl vede venind, așteaptă să intre cât mai mulți inamici în zonă: cât timp mai sosesc alții
   * (numărul crește sau sunt încă pe drum, aproape), până la WRATH_MAX_WAIT secunde.
   * Nu așteaptă niciodată cu prețul unei clădiri: dacă un turn, o baracă sau castelul ar cădea în câteva secunde,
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
   * True dacă o clădire a cetății e pe cale să cadă: la ritmul în care pierde viață acum
   * ar ajunge la zero în mai puțin de WRATH_SAFETY secunde, sau e lovit și are deja viața foarte mică.
   */
  private buildingThreat(sim: Simulation): boolean {
    const p = sim.players[this.slot];
    const buildings = [p.castle, ...p.towers, ...p.barracks];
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
   * Ce alege la evenimentul formațiilor de la valul `wave`, după personalitate: agresivul pana, defensivul zidul de
   * scuturi, echilibratul linia de bătaie, iar cel economic ia aurul. La un eveniment târziu ia și el linia de bătaie:
   * aurul ar însemna doar cât câștigă oricum într-un minut și ceva, iar în lupta finală i-ar lipsi formația.
   */
  chooseFormation(wave: number): FormationPick {
    const pick = FORMATION_BY_PERSONALITY[this.personality];
    return pick === 'gold' && wave >= FORMATION_EVENT.lateWaves[0] ? 'line' : pick;
  }

  /**
   * Culoarul cel mai important acum (pe el trimite eroul și la baraca lui cumpără întâi): dacă baza e asediată, cel de unde
   * vin cei mai mulți inamici; altfel, cel spre inamicul cu cetatea cea mai slăbită (acolo e mai ușor de dărâmat ceva).
   */
  chooseLane(sim: Simulation, lanes = laneTargets(this.slot)): number {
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

  /** Pe ce culoar trimite eroul: cel mai important dintre cele cu baraca în picioare; null dacă nu mai e niciuna. */
  heroLane(sim: Simulation): number | null {
    const lanes = laneTargets(this.slot).filter((l) => sim.barracksOf(this.slot, l)!.alive);
    return lanes.length > 0 ? this.chooseLane(sim, lanes) : null;
  }

  /** Câți inamici sunt lângă castel și câtă viață (din viața maximă) a pierdut castelul în ultimele secunde. */
  private assessDanger(sim: Simulation): { underAttack: boolean; enemiesNear: number; hpLost: number } {
    const c = sim.players[this.slot].castle;
    let enemiesNear = 0;
    for (const u of sim.units) {
      if (u.owner !== this.slot && u.alive && Math.hypot(u.x - c.x, u.y - c.y) < DANGER_RADIUS) enemiesNear++;
    }
    // Viața cetății: castelul plus turnurile și barăcile (inamicii pe ele le lovesc întâi).
    const { towers, barracks } = sim.players[this.slot];
    const buildings = [c, ...towers, ...barracks];
    const hp = buildings.reduce((s, b) => s + Math.max(0, b.hp), 0);
    const maxHp = buildings.reduce((s, b) => s + b.maxHp, 0);
    this.hpHistory.push({ t: sim.time, hp });
    while (this.hpHistory.length > 0 && this.hpHistory[0].t < sim.time - HP_WINDOW) this.hpHistory.shift();
    const peak = Math.max(...this.hpHistory.map((h) => h.hp));
    const hpLost = Math.max(0, peak - hp) / maxHp;
    return { underAttack: enemiesNear >= DANGER_UNITS || hpLost >= HP_LOSS_ALARM, enemiesNear, hpLost };
  }

  private defenseAction(sim: Simulation, enemiesNear: number, hpLost: number): PlanAction | null {
    const c = sim.players[this.slot].castle;
    // Un atac mare: un erou iese din castel și se bate întâi cu cei care asediază cetatea.
    // Dacă e mort și are aurul, plătește să-l aducă înapoi mai devreme (heroCost e atunci mai mare).
    const hero = this.heroToBuy(sim, true);
    const heroCost = hero === null ? Infinity : sim.heroCost(this.slot, hero)!;
    if (enemiesNear >= DANGER_REINFORCE && sim.players[this.slot].gold >= heroCost) return 'hero';
    if ((c.hp / c.maxHp < 0.85 || hpLost >= HP_LOSS_ALARM) && this.available(sim, 'fortify')) return 'fortify';
    if (this.available(sim, 'armor')) return 'armor';
    if (this.available(sim, 'levy')) return 'levy';
    return null;
  }

  /** Pasul curent din plan: întâi deschiderea, apoi lista de joc târziu, la rând, iar la urmă orice upgrade rămas. */
  private planAction(sim: Simulation): PlanAction | null {
    while (this.step < this.opening.length) {
      const a = this.opening[this.step];
      if (this.available(sim, a)) return a;
      this.step++;
      this.barracksDone = 0;
    }
    const loop = LATE_GAME[this.personality];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[(this.lateStep + i) % loop.length];
      if (this.available(sim, a)) {
        this.lateStep += i;
        if (i > 0) this.barracksDone = 0;
        return a;
      }
    }
    // Lista s-a terminat: ia și ce i-a mai rămas la castel (agresivul nu are „Fortify Castle” și „Trade Routes” în ea).
    // Când nu mai are nimic de cumpărat, aurul merge pe eroi: pe unul mort îl aduce înapoi mai devreme.
    const rest = UPGRADES.map((u) => u.id).find((id) => this.available(sim, id));
    return rest ?? (this.heroToBuy(sim, true) !== null ? 'hero' : null);
  }

  /** Pasul din plan se poate cumpăra acum; un erou, doar cu prețul obișnuit (planul nu plătește pentru așteptare). */
  private available(sim: Simulation, a: PlanAction): boolean {
    if (a === 'hero') return this.heroToBuy(sim, false) !== null;
    return isBarracksUpgrade(a) ? this.upgradeLane(sim, a) !== null : sim.upgradeCost(this.slot, a) !== null;
  }

  /**
   * Eroul pe care îl cumpără acum: cel mai ieftin dintre cei care nu sunt pe hartă (cu prețul obișnuit, întâi primul), dacă
   * are o baracă în picioare de unde să plece. Fără `anyPrice`, doar unul cu prețul obișnuit. Null dacă nu e niciunul.
   */
  private heroToBuy(sim: Simulation, anyPrice: boolean): HeroIndex | null {
    if (sim.barracksAlive(this.slot) === 0) return null;
    let best: HeroIndex | null = null;
    let bestCost = Infinity;
    for (const i of HERO_INDEXES) {
      const cost = sim.heroCost(this.slot, i);
      if (cost === null || (!anyPrice && sim.heroCooldown(this.slot, i) !== 0)) continue;
      if (cost < bestCost) {
        best = i;
        bestCost = cost;
      }
    }
    return best;
  }

  private tryBuy(sim: Simulation, a: PlanAction): boolean {
    this.goalLane = a !== 'hero' && isBarracksUpgrade(a) ? this.upgradeLane(sim, a) : null;
    if (a === 'hero') {
      const hero = this.heroToBuy(sim, true);
      return hero !== null && sim.buyHero(this.slot, this.heroLane(sim)!, hero);
    }
    return sim.buy(this.slot, a, this.goalLane ?? undefined);
  }

  /**
   * Baraca la care cumpără următorul nivel: cea rămasă în urmă; la egalitate, cea de pe culoarul cel mai important acum.
   * Null dacă upgrade-ul nu se poate cumpăra la niciuna (distruse, blocate până la alt tier, la nivel maxim).
   */
  private upgradeLane(sim: Simulation, id: BarracksUpgradeId): number | null {
    const lanes = laneTargets(this.slot).filter((l) => sim.upgradeCost(this.slot, id, l) !== null);
    if (lanes.length === 0) return null;
    const lowest = Math.min(...lanes.map((l) => sim.upgradeLevel(this.slot, id, l)));
    const behind = lanes.filter((l) => sim.upgradeLevel(this.slot, id, l) === lowest);
    if (behind.length === 1) return behind[0];
    const first = this.chooseLane(sim);
    return behind.includes(first) ? first : behind[0];
  }
}

