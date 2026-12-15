import { describe, expect, it } from 'vitest';
import { PLAYABLE_CIVS, type CivId } from '../src/game/civs';
import { CASTLE, MAP_MARGIN, SIM_DT, WORLD_SIZE } from '../src/game/config';
import { ECONOMY, UPGRADE_BY_ID } from '../src/game/economy';
import { CASTLE_POS, CENTER_NODE, LANE_EDGES, laneRoute, laneTargets, shortestPath } from '../src/game/map';
import { Simulation } from '../src/game/sim';

const CIVS4: CivId[] = ['romani', 'daci', 'egipteni', 'vikingi'];

/** humanSlot -1 = toți jucătorii sunt controlați de calculator. */
function runToEnd(civs: CivId[], seed: number, maxMinutes = 40, humanSlot = -1): Simulation {
  const sim = new Simulation({ civs, humanSlot, seed });
  const maxSteps = (maxMinutes * 60) / SIM_DT;
  for (let i = 0; i < maxSteps && !sim.isOver; i++) sim.step(SIM_DT);
  return sim;
}

describe('harta', () => {
  it('fiecare bază are 3 culoare: doi vecini și baza opusă', () => {
    expect(laneTargets(0)).toEqual([1, 3, 2]);
    expect(laneTargets(3)).toEqual([0, 2, 1]);
  });

  it('vecinii sunt legați pe margine prin colțul dintre ei, baza opusă prin centru', () => {
    // Colțurile sunt nodurile 4-7: colțul 4+k se află între baza k și baza k+1.
    expect(laneRoute(0, 1)).toEqual([0, 4, 1]);
    expect(laneRoute(0, 3)).toEqual([0, 7, 3]);
    expect(laneRoute(2, 3)).toEqual([2, 6, 3]);
    expect(laneRoute(0, 2)).toEqual([0, CENTER_NODE, 2]);
    expect(laneRoute(3, 1)).toEqual([3, CENTER_NODE, 1]);
  });

  it('castelele sunt în cruce, la mijlocul laturilor', () => {
    const mid = WORLD_SIZE / 2;
    expect(CASTLE_POS.map((p) => [p.x, p.y])).toEqual([
      [mid, MAP_MARGIN],
      [WORLD_SIZE - MAP_MARGIN, mid],
      [mid, WORLD_SIZE - MAP_MARGIN],
      [MAP_MARGIN, mid],
    ]);
  });

  it('cel mai scurt drum folosește doar culoarele existente', () => {
    const path = shortestPath(0, 2);
    expect(path[0]).toBe(0);
    expect(path[path.length - 1]).toBe(2);
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]];
      expect(LANE_EDGES.some(([x, y]) => (x === a && y === b) || (x === b && y === a))).toBe(true);
    }
  });
});

describe('simularea', () => {
  it('armura reduce daunele ca în Warcraft 3', () => {
    expect(Simulation.armorMultiplier(0)).toBe(1);
    expect(Simulation.armorMultiplier(5)).toBeCloseTo(0.769, 2);
  });

  it('primul val trimite unități pe toate cele 3 culoare ale fiecărei baze', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: 3, seed: 1 });
    for (let i = 0; i < 4 / SIM_DT; i++) sim.step(SIM_DT);
    expect(sim.wave).toBe(1);
    for (let slot = 0; slot < 4; slot++) {
      const targets = new Set(sim.units.filter((u) => u.owner === slot).map((u) => u.targetBase));
      expect([...targets].sort()).toEqual(laneTargets(slot).sort());
      // Calculatorul poate cumpăra „Conscription” înainte de primul val (un soldat în plus pe culoar).
      expect(sim.unitCount(slot)).toBe(3 * (5 + sim.players[slot].levels.levy));
    }
    expect(sim.unitCount(3)).toBe(3 * 5);
  });

  it('un meci se termină cu un câștigător și cu locurile 1-4 împărțite corect', () => {
    const sim = runToEnd(CIVS4, 42);
    expect(sim.isOver).toBe(true);
    const places = sim.players.map((p) => p.place).sort();
    expect(places).toEqual([1, 2, 3, 4]);
    expect(sim.players[sim.winner!].place).toBe(1);
  }, 120_000);

  it('meciurile se termină pentru orice așezare a civilizațiilor', () => {
    const ids = PLAYABLE_CIVS.map((c) => c.id);
    for (let seed = 1; seed <= 4; seed++) {
      const civs = [...ids.slice(seed % 4), ...ids.slice(0, seed % 4)];
      const sim = runToEnd(civs, seed);
      expect(sim.isOver, `seed ${seed}`).toBe(true);
    }
  }, 300_000);

  it('civilizația de test (Atlanteans) câștigă repede, ca să putem testa finalul meciului', () => {
    for (let seed = 1; seed <= 3; seed++) {
      // Jucătorul uman cu Atlanteans nu cumpără nimic și tot câștigă.
      const sim = runToEnd(['romani', 'daci', 'atlanti', 'vikingi'], seed, 10, 2);
      expect(sim.isOver).toBe(true);
      expect(sim.players[sim.winner!].civ.id).toBe('atlanti');
      expect(sim.time).toBeLessThan(5 * 60);
    }
  }, 120_000);
});

describe('economia', () => {
  const HUMAN = 3;
  const newSim = (seed = 7) => new Simulation({ civs: CIVS4, humanSlot: HUMAN, seed });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };

  it('aurul crește în timp cu venitul de bază', () => {
    const sim = newSim();
    expect(sim.players[HUMAN].gold).toBe(ECONOMY.startGold);
    expect(sim.income(HUMAN)).toBe(ECONOMY.baseIncome);
    run(sim, 2);
    expect(sim.players[HUMAN].gold).toBeCloseTo(ECONOMY.startGold + 2 * ECONOMY.baseIncome, 1);
  });

  it('cumpărarea scade aurul, crește nivelul și trimite un eveniment', () => {
    const sim = newSim();
    const me = sim.players[HUMAN];
    const cost = UPGRADE_BY_ID.attack.cost(0);
    expect(sim.upgradeCost(HUMAN, 'attack')).toBe(cost);
    expect(sim.buy(HUMAN, 'attack')).toBe(true);
    expect(me.gold).toBe(ECONOMY.startGold - cost);
    expect(me.levels.attack).toBe(1);
    expect(sim.upgradeCost(HUMAN, 'attack')).toBe(UPGRADE_BY_ID.attack.cost(1));
    expect(sim.takeEvents()).toContainEqual({ type: 'upgrade', slot: HUMAN, id: 'attack', level: 1 });
  });

  it('nu se poate cumpăra fără destul aur sau peste nivelul maxim', () => {
    const sim = newSim();
    const me = sim.players[HUMAN];
    me.gold = 10;
    expect(sim.canBuy(HUMAN, 'attack')).toBe(false);
    expect(sim.buy(HUMAN, 'attack')).toBe(false);
    expect(me.gold).toBe(10);
    expect(me.levels.attack).toBe(0);

    me.gold = 1_000_000;
    for (let i = 0; i < 20; i++) sim.buy(HUMAN, 'tier');
    expect(me.levels.tier).toBe(UPGRADE_BY_ID.tier.maxLevel);
    expect(sim.upgradeCost(HUMAN, 'tier')).toBeNull();
    expect(sim.buy(HUMAN, 'tier')).toBe(false);
  });

  it('Trade Routes crește venitul, Fortify Castle crește viața castelului', () => {
    const sim = newSim();
    const me = sim.players[HUMAN];
    me.gold = 10_000;
    sim.buy(HUMAN, 'trade');
    expect(sim.income(HUMAN)).toBe(ECONOMY.baseIncome + ECONOMY.incomePerTrade);
    sim.buy(HUMAN, 'fortify');
    expect(me.castle.maxHp).toBeGreaterThan(CASTLE.hp);
    expect(me.castle.hp).toBe(me.castle.maxHp);
    expect(sim.castleDamage(HUMAN)).toBeGreaterThan(CASTLE.damage);
  });

  it('upgrade-urile de atac și armură se aplică și unităților deja pe hartă', () => {
    const sim = newSim();
    run(sim, 4);
    const u = sim.units.find((x) => x.owner === HUMAN)!;
    const dmg = sim.unitDamage(u);
    const armor = sim.armorOf(u);
    sim.players[HUMAN].gold = 10_000;
    sim.buy(HUMAN, 'attack');
    sim.buy(HUMAN, 'armor');
    expect(sim.unitDamage(u)).toBeGreaterThan(dmg);
    expect(sim.armorOf(u)).toBe(armor + 1);
  });

  it('Barracks deblochează unitățile grele (Tier 2) și mașinile de asediu (Tier 3)', () => {
    const sim = newSim();
    sim.players[HUMAN].gold = 10_000;
    sim.buy(HUMAN, 'tier');
    run(sim, 4);
    const mine = () => sim.units.filter((u) => u.owner === HUMAN);
    expect(mine().filter((u) => u.kind === 'heavy')).toHaveLength(3);
    expect(mine().filter((u) => u.kind === 'siege')).toHaveLength(0);
    sim.buy(HUMAN, 'tier');
    run(sim, 18);
    expect(mine().filter((u) => u.kind === 'siege').length).toBeGreaterThan(0);
  });

  it('Conscription adaugă un soldat pe fiecare culoar', () => {
    const sim = newSim();
    sim.buy(HUMAN, 'levy');
    run(sim, 4);
    expect(sim.unitCount(HUMAN)).toBe(3 * 6);
  });

  it('uciderea unităților aduce aur', () => {
    const sim = newSim();
    const me = sim.players[HUMAN];
    run(sim, 90);
    expect(me.kills).toBeGreaterThan(0);
    // Jucătorul uman nu a cumpărat nimic: aurul în plus față de venit vine doar din recompense.
    expect(me.gold).toBeGreaterThan(ECONOMY.startGold + ECONOMY.baseIncome * sim.time + me.kills * 4);
  });

  it('calculatorul cumpără upgrade-uri', () => {
    const sim = newSim();
    run(sim, 120);
    for (const p of sim.players) {
      const total = Object.values(p.levels).reduce((a, b) => a + b, 0);
      if (p.isHuman) expect(total).toBe(0);
      else expect(total).toBeGreaterThan(0);
    }
  });
});
