// Panoul „Your fortress”: câte o filă pentru castel și pentru fiecare baracă, cu ce se cumpără la clădirea aleasă.
// La castel sunt upgrade-urile pentru toată armata și cetate; la o baracă, cele doar pentru culoarul ei.
// Clădirea se alege de aici, cu o tastă sau apăsând-o pe hartă. Comenzile le trimite mai departe main.ts.

import { $, isOff, setOff, setText } from './dom';
import { HERO_INDEXES, UNIT_KINDS, type HeroIndex } from './game/civs';
import { CLASS_NAMES } from './game/counters';
import { BARRACKS } from './game/config';
import { LEVY_ORDER, UPGRADES, type UpgradeDef, type UpgradeId } from './game/economy';
import { HERO } from './game/heroes';
import { laneName, laneTargets, lanesLeftToRight } from './game/map';
import type { Building, Simulation } from './game/sim';
import { describeSpecialty, specialtyNow, specialtyRow, specialtySetRow, type SpecialtyRow } from './game/specialties';
import { infoBody, infoIcon } from './infoTip';

/** O clădire a cetății: castelul, sau baraca de pe culoarul spre baza cu numărul dat. */
export type FortressBuilding = 'castle' | number;

/** Tastele filelor, de la stânga la dreapta: castelul, apoi barăcile. */
export const FORTRESS_KEYS = ['X', 'C', 'V', 'B'];

/** Cât timp (ms) nu se cumpără nimic după ce o baracă a căzut sau e gata reclădită: sub cursor a ajuns alt card. */
const SWAP_GUARD_MS = 500;

/**
 * Cât timp (ms) așteaptă cardul „Send hero” a doua apăsare, când eroul e adus înapoi mai devreme, pe mai mult aur decât
 * prețul obișnuit: până la reînviere cardul era inactiv, deci un tap din greșeală nu trebuie să coste 1.400 de aur.
 */
const CONFIRM_MS = 3000;
/** A doua apăsare contează abia după atâtea ms: un dublu-click sau un dublu-tap nu trece de confirmare. */
const CONFIRM_DELAY_MS = 350;

export interface FortressActions {
  buy(id: UpgradeId, lane?: number): void;
  rebuild(lane: number): void;
  sendHero(lane: number, hero: HeroIndex): void;
  /** S-a ales o clădire (ca s-o arate și harta). */
  selected(building: FortressBuilding): void;
}

/** Un card din magazin: se creează o singură dată pe meci și apoi doar se actualizează (altfel s-ar pierde click-uri). */
interface Card {
  el: HTMLButtonElement;
  /** Prețul (sau „MAX”), rândul mic de sub nume și textul de la „i”. */
  show(cost: string, detail: string, info: string, canBuy: boolean): void;
}

export class FortressPanel {
  /** Clădirea aleasă; la începutul meciului, castelul. */
  building: FortressBuilding = 'castle';
  /** Clădirile, în ordinea filelor (și a tastelor): castelul, apoi barăcile de la stânga la dreapta. */
  readonly buildings: FortressBuilding[];
  private readonly tabs = new Map<FortressBuilding, { tab: HTMLButtonElement; hp: HTMLElement }>();
  private readonly castleCards: { card: Card; def: UpgradeDef }[];
  private readonly barracksCards: { card: Card; def: UpgradeDef }[];
  private readonly rebuildCard: Card;
  /** Câte un card pentru fiecare dintre cei doi eroi („Send Caesar”, „Send Vitruvius”). */
  private readonly heroCards: [Card, Card];
  /** Baraca arătată acum și dacă era în picioare la ultima actualizare; `guardUntil`: până când cardurile nu răspund. */
  private shown: { building: FortressBuilding; standing: boolean } | null = null;
  private guardUntil = 0;
  /**
   * Când (performance.now) s-a cerut confirmarea pe cardul fiecărui erou; a doua apăsare plătește până la +CONFIRM_MS.
   * Separat pe fiecare card: o apăsare pe celălalt erou nu trebuie să plătească.
   */
  private heroArmedAt: [number, number] = [-Infinity, -Infinity];
  /** Culoarul (baza spre care duce) pe care a fost trimis ultima oară fiecare erou. */
  private readonly heroLanes: [number | null, number | null] = [null, null];

  /** `heroRules`: regulile fiecărui erou (cine e, preț, cât aștepți după ce moare, experiență), pentru „i”-ul cardului lui. */
  constructor(
    private readonly sim: Simulation,
    private readonly slot: number,
    private readonly actions: FortressActions,
    private readonly heroRules: (hero: HeroIndex) => string,
  ) {
    this.buildings = ['castle', ...lanesLeftToRight(slot)];
    const tabs = $('fort-tabs');
    tabs.innerHTML = '';
    this.buildings.forEach((b, i) => {
      const tab = document.createElement('button');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'fort-panel');
      tab.title = `Key ${FORTRESS_KEYS[i]}`;
      tab.innerHTML = '<span></span><span class="hpbar"><i></i></span>';
      setText(tab.firstElementChild!, b === 'castle' ? 'Castle' : laneName(slot, b));
      tab.addEventListener('click', () => this.select(b));
      tabs.append(tab);
      this.tabs.set(b, { tab, hp: tab.querySelector<HTMLElement>('.hpbar i')! });
    });

    $('hud-shop').innerHTML = '';
    const lane = () => this.building as number;
    this.rebuildCard = this.makeCard('Rebuild Barracks', () => actions.rebuild(lane()), 'rebuild');
    const upgrades = (at: UpgradeDef['at']) =>
      UPGRADES.filter((def) => def.at === at).map((def) => ({
        def,
        card: this.makeCard(def.name, () => actions.buy(def.id, at === 'barracks' ? lane() : undefined)),
      }));
    this.barracksCards = upgrades('barracks');
    this.castleCards = upgrades('castle');
    const heroes = sim.players[slot].civ.heroes;
    this.heroCards = [
      this.makeCard(`Send ${heroes[0].short}`, () => this.sendHero(lane(), 0), 'send-hero'),
      this.makeCard(`Send ${heroes[1].short}`, () => this.sendHero(lane(), 1), 'send-hero'),
    ];
    this.update();
  }

  /** Un erou al jucătorului a pornit pe culoarul spre baza `lane` (din evenimentul `hero`), ca să scrie pe card unde e. */
  heroSent(hero: HeroIndex, lane: number): void {
    this.heroLanes[hero] = lane;
  }

  select(b: FortressBuilding): void {
    this.building = b;
    this.heroArmedAt = [-Infinity, -Infinity];
    this.update();
    this.actions.selected(b);
  }

  update(): void {
    const { sim, slot, building } = this;
    const me = sim.players[slot];
    for (const [b, { tab, hp }] of this.tabs) {
      const state = this.stateOf(b);
      const left = this.rebuildLeft(b);
      // Cât se reclădește, bara arată cât e gata din baracă.
      const share = left !== null ? (1 - left / BARRACKS.rebuildTime) * 100 : state.alive ? (state.hp / state.maxHp) * 100 : 0;
      tab.setAttribute('aria-selected', String(b === building));
      tab.classList.toggle('down', !state.alive && left === null);
      hp.style.width = `${share}%`;
      hp.style.background = left !== null ? 'var(--rebuild)' : share > 60 ? '#4cd137' : share > 30 ? '#fbc531' : '#e84118';
    }

    const state = this.stateOf(building);
    const left = this.rebuildLeft(building);
    const regen = building === 'castle' ? sim.castleRegen(slot) : sim.towerRegen(slot);
    setText($('fort-name'), building === 'castle' ? 'Castle' : `${laneName(slot, building)} barracks`);
    // La barăci numele e mai lung: cât se repară singure scrie doar la „i”, ca viața să încapă pe același rând.
    const repair = building === 'castle' && regen > 0 ? ` (+${regen}/s)` : '';
    setText($('fort-health'), state.alive ? `${Math.ceil(state.hp)} / ${state.maxHp}${repair}` : left !== null ? `Ready in ${Math.ceil(left)}s` : 'Destroyed');
    setText(
      infoBody($('fort-info')),
      building === 'castle'
        ? 'Upgrades here help your whole army and fortress. To strengthen one lane, pick a barracks. ' +
            'Enemies can attack the castle only after they destroy both towers and the barracks of a lane.'
        : state.alive
          ? "This lane's waves march out of here. What you buy here counts only for this lane. " +
            'Enemies can attack the barracks only after both towers next to it have fallen. ' +
            (regen > 0 ? `It repairs itself: ${regen} HP per second. ` : '') +
            'While enemies are at your fortress, its waves gather by the castle to defend it.'
          : 'Until you rebuild it, this barracks sells nothing, and it does not repair itself. ' +
            'Your units from other lanes that chase enemies onto this lane stay on it and march on to its end.',
    );
    this.updateLane();
    // Specialitatea care ține de toate upgrade-urile de la castel (la daci) stă o singură dată, deasupra cardurilor.
    const set = building === 'castle' && me.castle.alive ? specialtySetRow(me.civ, me.levels) : null;
    $('fort-specialty').classList.toggle('hidden', !set);
    setText($('fort-set'), set ?? '');
    if (set) this.showRule(infoBody($('fort-specialty')));
    this.updateCards(me.castle.alive);
  }

  private stateOf(b: FortressBuilding): Building {
    return b === 'castle' ? this.sim.players[this.slot].castle : this.sim.barracksOf(this.slot, b)!;
  }

  private rebuildLeft(b: FortressBuilding): number | null {
    return b === 'castle' ? null : this.sim.rebuildLeft(this.slot, b);
  }

  /** Rândurile doar pentru o baracă: spre cine duce culoarul (sub nume) și ce trimite la valul următor (sub carduri). */
  private updateLane(): void {
    const { sim, slot, building } = this;
    const lane = building === 'castle' ? null : sim.players[building];
    $('fort-lane').classList.toggle('hidden', !lane);
    const kinds = building === 'castle' ? [] : sim.nextWaveKinds(slot, building);
    $('fort-next').classList.toggle('hidden', kinds.length === 0);
    if (!lane) return;
    $('fort-lane').style.setProperty('--civ', lane.css);
    setText($('fort-target'), `${lane.name}${lane.castle.alive ? '' : ' (fallen)'}`);
    const units = sim.players[slot].civ.units;
    const count = UNIT_KINDS.map((k) => [kinds.filter((x) => x === k).length, k] as const).filter(([n]) => n > 0);
    // Ceasul de sus arată valul următor; pe culoarul unei barăci distruse, al lui poate veni mai târziu.
    const wait = this.stateOf(building as number).alive ? '' : ` here in ${Math.ceil(sim.nextWaveIn(slot, building as number))}s`;
    // Numărul nu se desparte de nume la capătul rândului.
    setText($('fort-next'), `Next wave${wait}: ${count.map(([n, k]) => `${n}×\u00a0${units[k].name}`).join(', ')}`);
  }

  private updateCards(alive: boolean): void {
    const { sim, slot, building } = this;
    const gold = sim.players[slot].gold;
    const lane = building === 'castle' ? undefined : building;
    const standing = lane !== undefined && this.stateOf(building).alive;
    // La o baracă distrusă sau gata reclădită cardurile se schimbă pe loc: un click pornit înainte ar cumpăra altceva.
    if (this.shown?.building === building && this.shown.standing !== standing) this.guardUntil = performance.now() + SWAP_GUARD_MS;
    this.shown = { building, standing };
    const show = (cards: { card: Card }[], visible: boolean) => cards.forEach(({ card }) => card.el.classList.toggle('hidden', !visible));
    show(this.castleCards, alive && lane === undefined);
    show(this.barracksCards, alive && standing);
    show(this.heroCards.map((card) => ({ card })), alive && standing);
    show([{ card: this.rebuildCard }], alive && lane !== undefined && !standing);
    $('fort-fallen').classList.toggle('hidden', alive);
    if (!alive) return;

    for (const { card, def } of lane === undefined ? this.castleCards : this.barracksCards) this.updateUpgrade(card, def, lane);
    if (lane === undefined) return;

    if (standing) {
      for (const i of HERO_INDEXES) this.updateHeroCard(i, lane);
      return;
    }
    const cost = sim.rebuildCost(slot, lane);
    const left = sim.rebuildLeft(slot, lane);
    const detail = gold < BARRACKS.rebuildCost ? `Not enough gold · takes ${BARRACKS.rebuildTime}s` : `Takes ${BARRACKS.rebuildTime}s, even with enemies around`;
    this.rebuildCard.show(
      left === null ? `${BARRACKS.rebuildCost} g` : `${Math.ceil(left)}s`,
      left === null ? detail : 'Being rebuilt: enemies cannot stop it',
      `Brings the barracks back at full health, with the tier and soldiers you bought here, but without its towers. It takes ${BARRACKS.rebuildTime} seconds, and enemies cannot stop it. ` +
        `Until it is ready, only 1 in ${BARRACKS.ruinedWaveEvery} waves marches on this lane (out of the castle), your heroes cannot be sent here, and enemies can attack your castle.`,
      cost !== null && gold >= cost,
    );
  }

  private updateUpgrade(card: Card, def: UpgradeDef, lane: number | undefined): void {
    const { sim, slot } = this;
    const { civ, levels } = sim.players[slot];
    const level = sim.upgradeLevel(slot, def.id, lane);
    this.showSpecialty(card, specialtyRow(civ, levels, def.id));
    if (level >= def.maxLevel) {
      const reached = def.id === 'tier' ? `Tier ${level + 1} / ${def.maxLevel + 1}` : `Level ${level} / ${def.maxLevel}`;
      card.show('MAX', reached, 'Fully upgraded.', false);
      card.el.classList.add('maxed');
      return;
    }
    card.el.classList.remove('maxed');
    // Blocat până la un anumit tier al barăcii (Conscription): arătăm totuși prețul, ca să știi cât te va costa.
    const needed = sim.upgradeLocked(slot, def.id, lane);
    const next = { tier: level === 0 ? civ.units.heavy.name : civ.units.siege.name, levy: civ.units[LEVY_ORDER[level]]?.name }[def.id as string];
    const detail = [
      def.id === 'tier' ? `Tier ${level + 1} / ${def.maxLevel + 1}` : `Level ${level} / ${def.maxLevel}`,
      ...(needed !== null ? [`needs Tier ${needed + 1}`] : next ? [`next: ${next}`] : []),
    ].join(' · ');
    const describe = `${def.describe(level, civ)}.`;
    card.show(
      `${def.cost(level)} g`,
      detail,
      needed === null ? describe : `First upgrade these barracks to Tier ${needed + 1}. Then: ${describe}`,
      sim.canBuy(slot, def.id, lane),
    );
  }

  /** La upgrade-ul de care ține specialitatea imperiului: un rând în plus pe card (gri dacă o slăbește), iar la „i” și regula ei. */
  private showSpecialty(card: Card, row: SpecialtyRow | null): void {
    const line = card.el.querySelector('.up-specialty')!;
    setText(line, row?.text ?? '');
    line.classList.toggle('hidden', !row);
    line.classList.toggle('loss', !!row?.loss);
    card.el.classList.toggle('special', !!row);
    const rule = card.el.querySelector('.info-rule')!;
    rule.classList.toggle('hidden', !row);
    if (row) this.showRule(rule);
  }

  /** Regula specialității și cât aduce acum, la „i”: cu numele îngroșat, ca în meniu (elementul are un <b> și un <span>). */
  private showRule(el: Element): void {
    const me = this.sim.players[this.slot];
    setText(el.firstElementChild!, me.civ.specialty!.name);
    setText(el.lastElementChild!, ` (${me.civ.name} only): ${describeSpecialty(me.civ)} ${specialtyNow(me)}`.trimEnd());
  }

  /** Cardul unui erou la baraca de pe culoarul spre `lane`: prețul, unde e eroul sau cât mai e de așteptat. */
  private updateHeroCard(hero: HeroIndex, lane: number): void {
    const { sim, slot } = this;
    const me = sim.players[slot];
    const def = me.civ.heroes[hero];
    const { level } = me.heroes[hero];
    const cost = sim.heroCost(slot, hero);
    const wait = sim.heroCooldown(slot, hero) ?? 0;
    const canBuy = cost !== null && me.gold >= cost;
    const armed = canBuy && wait > 0 && this.heroArmed(hero);
    this.heroCards[hero].el.classList.toggle('armed', armed);
    // Cât se așteaptă după moartea lui, prețul scade live: 450 + 10 g pentru fiecare secundă de pe card. Cele două
    // variante: plătești acum prețul mare, sau 450 când se termină așteptarea.
    const waiting = armed
      ? `Press again to pay ${cost} g`
      : `${canBuy ? 'Skip the wait, or' : 'Not enough gold ·'} ${HERO.cost} g in ${Math.ceil(wait)}s`;
    const sentTo = this.heroLanes[hero];
    const onMap = `Lv ${level} · ${sentTo !== null && laneTargets(slot).includes(sentTo) ? `on the ${laneName(slot, sentTo).toLowerCase()} lane` : 'on the battlefield'}`;
    const ready = `Lv ${level} ${CLASS_NAMES[def.stats.unitClass].toLowerCase()} · down the ${laneName(slot, lane).toLowerCase()} lane`;
    const onField = sim.heroOf(slot, hero) !== undefined;
    // Cât e pe hartă nu are preț: cardul spune doar că luptă.
    this.heroCards[hero].show(onField ? 'In battle' : `${cost ?? HERO.cost} g`, onField ? onMap : wait > 0 ? waiting : ready, this.heroRules(hero), canBuy);
  }

  /** Cardul eroului așteaptă confirmarea (a doua apăsare). */
  private heroArmed(hero: HeroIndex): boolean {
    return performance.now() < this.heroArmedAt[hero] + CONFIRM_MS;
  }

  /** Cardul unui erou: peste prețul obișnuit (eroul e adus înapoi mai devreme), prima apăsare doar cere confirmarea. */
  private sendHero(lane: number, hero: HeroIndex): void {
    const cost = this.sim.heroCost(this.slot, hero);
    if (cost !== null && cost > HERO.cost) {
      if (!this.heroArmed(hero)) {
        this.heroArmedAt[hero] = performance.now();
        this.update();
        return;
      }
      if (performance.now() < this.heroArmedAt[hero] + CONFIRM_DELAY_MS) return;
    }
    this.heroArmedAt[hero] = -Infinity;
    this.actions.sendHero(lane, hero);
  }

  private makeCard(name: string, onClick: () => void, className = ''): Card {
    const el = document.createElement('button');
    el.className = `upgrade ${className}`.trim();
    el.innerHTML = `
      <span class="up-top"><span class="up-name"><b></b></span><span class="up-cost"></span></span>
      <span class="up-level"></span><span class="up-specialty hidden"></span>`;
    el.querySelector('b')!.textContent = name;
    // Iconița stă în dreapta cardului, după preț, ca la abilități.
    el.querySelector('.up-top')!.appendChild(infoIcon('<span></span><span class="info-rule hidden"><b></b><span></span></span>', `About ${name}`));
    el.addEventListener('click', () => !isOff(el) && performance.now() >= this.guardUntil && onClick());
    $('hud-shop').append(el);
    return {
      el,
      show(cost, detail, info, canBuy) {
        setText(el.querySelector('.up-cost')!, cost);
        setText(el.querySelector('.up-level')!, detail);
        setText(infoBody(el).firstElementChild!, info);
        setOff(el, !canBuy);
      },
    };
  }
}
