// Panoul „Your fortress”: câte o filă pentru castel și pentru fiecare baracă, cu ce se cumpără la clădirea aleasă.
// La castel sunt upgrade-urile pentru toată armata și cetate; la o baracă, cele doar pentru culoarul ei.
// Clădirea se alege de aici, cu o tastă sau apăsând-o pe hartă. Comenzile le trimite mai departe main.ts.

import { $, isOff, setOff, setText } from './dom';
import { UNIT_KINDS } from './game/civs';
import { LEVY_ORDER, UPGRADES, type UpgradeDef } from './game/economy';
import { HERO } from './game/heroes';
import { laneName, lanesLeftToRight } from './game/map';
import type { Building, Simulation } from './game/sim';
import { infoBody, infoIcon } from './infoTip';
import type { UpgradeId } from './game/economy';

/** O clădire a cetății: castelul, sau baraca de pe culoarul spre baza cu numărul dat. */
export type FortressBuilding = 'castle' | number;

/** Tastele filelor, de la stânga la dreapta: castelul, apoi barăcile. */
export const FORTRESS_KEYS = ['X', 'C', 'V', 'B'];

export interface FortressActions {
  buy(id: UpgradeId, lane?: number): void;
  rebuild(lane: number): void;
  sendHero(lane: number): void;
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
  private readonly heroCard: Card;

  /** `heroRules`: regulile eroului (preț, cât aștepți după ce moare, experiență), pentru „i”-ul de la „Send hero”. */
  constructor(
    private readonly sim: Simulation,
    private readonly slot: number,
    private readonly actions: FortressActions,
    private readonly heroRules: string,
  ) {
    this.buildings = ['castle', ...lanesLeftToRight(slot)];
    const tabs = $('fort-tabs');
    tabs.innerHTML = '';
    this.buildings.forEach((b, i) => {
      const tab = document.createElement('button');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'fort-panel');
      tab.title = `Key ${FORTRESS_KEYS[i]}`;
      tab.innerHTML = '<span></span><i class="fort-hp"><i></i></i>';
      setText(tab.firstElementChild!, b === 'castle' ? 'Castle' : laneName(slot, b));
      tab.addEventListener('click', () => this.select(b));
      tabs.append(tab);
      this.tabs.set(b, { tab, hp: tab.querySelector<HTMLElement>('.fort-hp > i')! });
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
    this.heroCard = this.makeCard('Send hero', () => actions.sendHero(lane()), 'send-hero');
    this.update();
  }

  select(b: FortressBuilding): void {
    this.building = b;
    this.update();
    this.actions.selected(b);
  }

  update(): void {
    const { sim, slot, building } = this;
    const me = sim.players[slot];
    for (const [b, { tab, hp }] of this.tabs) {
      const state = this.stateOf(b);
      const share = state.alive ? (state.hp / state.maxHp) * 100 : 0;
      tab.setAttribute('aria-selected', String(b === building));
      tab.classList.toggle('down', !state.alive);
      hp.style.width = `${share}%`;
      hp.style.background = share > 60 ? '#4cd137' : share > 30 ? '#fbc531' : '#e84118';
    }

    const state = this.stateOf(building);
    const regen = building === 'castle' ? sim.castleRegen(slot) : sim.towerRegen(slot);
    setText($('fort-name'), building === 'castle' ? 'Castle' : `${laneName(slot, building)} barracks`);
    setText($('fort-health'), state.alive ? `${Math.ceil(state.hp)} / ${state.maxHp} HP${regen > 0 ? ` (+${regen}/s)` : ''}` : 'Destroyed');
    setText(
      infoBody($('fort-info')),
      building === 'castle'
        ? 'Upgrades here help your whole army and fortress. To strengthen one lane, pick a barracks.'
        : "This lane's waves march out of here. What you buy here counts only for this lane.",
    );
    this.updateLane();
    this.updateCards(me.castle.alive);
  }

  private stateOf(b: FortressBuilding): Building {
    return b === 'castle' ? this.sim.players[this.slot].castle : this.sim.barracksOf(this.slot, b)!;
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
    setText($('fort-next'), `Next wave: ${count.map(([n, k]) => `${n}× ${units[k].name}`).join(', ')}`);
  }

  private updateCards(alive: boolean): void {
    const { sim, slot, building } = this;
    const gold = sim.players[slot].gold;
    const lane = building === 'castle' ? undefined : building;
    const standing = lane !== undefined && this.stateOf(building).alive;
    const show = (cards: { card: Card }[], visible: boolean) => cards.forEach(({ card }) => card.el.classList.toggle('hidden', !visible));
    show(this.castleCards, alive && lane === undefined);
    show(this.barracksCards, alive && standing);
    show([{ card: this.heroCard }], alive && lane !== undefined);
    show([{ card: this.rebuildCard }], alive && lane !== undefined && !standing);
    $('fort-fallen').classList.toggle('hidden', alive);
    if (!alive) return;

    for (const { card, def } of lane === undefined ? this.castleCards : this.barracksCards) this.updateUpgrade(card, def, lane);
    if (lane === undefined) return;

    const cost = sim.heroCost(slot);
    const wait = sim.heroCooldown(slot) ?? 0;
    this.heroCard.show(
      `${HERO.cost} g`,
      wait > 0 ? `Back in ${Math.ceil(wait)}s` : cost === null ? 'Already on the battlefield' : `Down the ${laneName(slot, lane).toLowerCase()} lane`,
      this.heroRules,
      cost !== null && gold >= cost,
    );
    const rebuild = sim.rebuildCost(slot, lane);
    if (rebuild === null) return;
    const blocked = sim.rebuildBlocked(slot, lane);
    this.rebuildCard.show(
      `${rebuild} g`,
      blocked ? 'Enemies too close to the ruins' : 'This lane sends no waves',
      'Keeps the tier and soldiers you bought here. Only possible while no enemy is near the ruins. Until then, only Reinforcements march on this lane, out of the castle.',
      !blocked && gold >= rebuild,
    );
  }

  private updateUpgrade(card: Card, def: UpgradeDef, lane: number | undefined): void {
    const { sim, slot } = this;
    const civ = sim.players[slot].civ;
    const level = sim.upgradeLevel(slot, def.id, lane);
    if (level >= def.maxLevel) {
      card.show('MAX', def.id === 'tier' ? `Tier ${level + 1} / ${def.maxLevel + 1}` : `Level ${level} / ${def.maxLevel}`, 'Fully upgraded.', false);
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

  private makeCard(name: string, onClick: () => void, className = ''): Card {
    const el = document.createElement('button');
    el.className = `upgrade ${className}`.trim();
    el.innerHTML = `
      <span class="up-top"><span class="up-name"><b></b></span><span class="up-cost"></span></span>
      <span class="up-level"></span>`;
    el.querySelector('b')!.textContent = name;
    // Iconița stă în dreapta cardului, după preț, ca la abilități.
    el.querySelector('.up-top')!.appendChild(infoIcon('', `About ${name}`));
    el.addEventListener('click', () => !isOff(el) && onClick());
    $('hud-shop').append(el);
    return {
      el,
      show(cost, detail, info, canBuy) {
        setText(el.querySelector('.up-cost')!, cost);
        setText(el.querySelector('.up-level')!, detail);
        setText(infoBody(el), info);
        setOff(el, !canBuy);
      },
    };
  }
}
