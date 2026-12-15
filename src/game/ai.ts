// Calculatorul: decide ce upgrade-uri cumpără fiecare imperiu controlat de el.

import { UPGRADES, type UpgradeId } from './economy';
import type { Rng } from './rng';
import type { Simulation } from './sim';

export type Personality = 'aggressive' | 'defensive' | 'economic' | 'balanced';
export const PERSONALITIES: Personality[] = ['aggressive', 'defensive', 'economic', 'balanced'];

/** Cât de mult preferă fiecare personalitate un anumit upgrade (1 = normal). */
const PREFERENCES: Record<Personality, Partial<Record<UpgradeId, number>>> = {
  aggressive: { attack: 1.6, levy: 1.6, tier: 1.3, trade: 0.6, fortify: 0.5 },
  defensive: { armor: 1.6, fortify: 2.2, attack: 0.9, levy: 0.8 },
  economic: { trade: 2.5, tier: 1.2, levy: 0.8 },
  balanced: {},
};

const THINK_INTERVAL = 1;

/**
 * Un jucător controlat de calculator. Alege un upgrade țintă (la întâmplare, dar ponderat după
 * personalitate și situație), strânge aur pentru el, îl cumpără, apoi alege altul.
 */
export class AiPlayer {
  private goal: UpgradeId | null = null;
  private nextThink = 0;

  constructor(
    readonly slot: number,
    readonly personality: Personality,
    private readonly rng: Rng,
  ) {}

  update(sim: Simulation): void {
    if (sim.time < this.nextThink) return;
    this.nextThink = sim.time + THINK_INTERVAL;
    if (!sim.players[this.slot].castle.alive) return;

    if (this.goal === null || sim.upgradeCost(this.slot, this.goal) === null) this.goal = this.pickGoal(sim);
    if (this.goal !== null && sim.buy(this.slot, this.goal)) this.goal = null;
  }

  private pickGoal(sim: Simulation): UpgradeId | null {
    const p = sim.players[this.slot];
    const minutes = sim.time / 60;
    const castleHp = p.castle.hp / p.castle.maxHp;
    const prefs = PREFERENCES[this.personality];

    const weights: [UpgradeId, number][] = [];
    for (const up of UPGRADES) {
      if (sim.upgradeCost(this.slot, up.id) === null) continue;
      let w = 3;
      switch (up.id) {
        case 'tier':
          w = minutes > 2 ? 7 : 2;
          break;
        case 'levy':
          w = 2;
          break;
        case 'fortify':
          w = castleHp < 0.6 ? 6 : 1;
          break;
        case 'trade':
          w = minutes < 5 ? 4 : 1;
          break;
      }
      weights.push([up.id, w * (prefs[up.id] ?? 1)]);
    }
    const total = weights.reduce((s, [, w]) => s + w, 0);
    if (total <= 0) return null;
    let r = this.rng.next() * total;
    for (const [id, w] of weights) {
      r -= w;
      if (r <= 0) return id;
    }
    return weights[weights.length - 1][0];
  }
}
