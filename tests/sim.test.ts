import { describe, expect, it } from 'vitest';
import { CIVS, MAX_UNIT_HP, PLAYABLE_CIVS, UNIT_KINDS, WAVE_KINDS, isRangedUnit, pickCivs, type CivId, type UnitKind } from '../src/game/civs';
import { COUNTERS, STRONG, WEAK, counterMultiplier, strongAgainst, weakAgainst } from '../src/game/counters';
import { BARRACKS, BASE, BUILDING_DAMAGE_BY_CLASS, CASTLE, CASTLE_WRATH, LANE_WIDTH, MAP_MARGIN, MONUMENT, REINFORCEMENTS, SIM_DT, TOWER, WAVE_INTERVAL, WORLD_SIZE, waveComposition } from '../src/game/config';
import { ECONOMY, EFFECTS, LEVY_ORDER, UPGRADES, UPGRADE_BY_ID, type BarracksUpgradeId, type CastleLevels } from '../src/game/economy';
import { HERO, HEROES, HERO_LEVELS, heroDamageFactor, heroHpFactor, heroPrice, heroRespawnTime, heroXpToNext, scaleEffect } from '../src/game/heroes';
import { PERSONALITIES, type Personality } from '../src/game/ai';
import { BACK_WALL, CASTLE_POS, CENTER, CENTER_NODE, LANE_EDGES, NODES, backOf, baseGates, clampToWalkable, distToSegment, laneRoute, laneTargets, onWalkableGround, shortestPath, type Vec } from '../src/game/map';
import { FORMATIONS, FORMATION_EVENT, FORMATION_IDS, formationGold, formationRanks, type FormationId, type FormationPick } from '../src/game/formations';
import { Simulation, playerLooks } from '../src/game/sim';

const CIVS4: CivId[] = ['romani', 'daci', 'egipteni', 'vikingi'];
const MID = WORLD_SIZE / 2;
const M = MAP_MARGIN;
const F = WORLD_SIZE - MAP_MARGIN;

/** Dărâmă turnurile unei cetăți (toate, sau doar pe cele ale unei porți). */
function razeTowers(sim: Simulation, slot: number, gate?: number): void {
  for (const t of sim.players[slot].towers) {
    if (gate !== undefined && t.gate !== gate) continue;
    t.hp = 0;
    t.alive = false;
  }
}

/** Cumpără câte un nivel la fiecare baracă a jucătorului (upgrade-urile barăcilor contează doar pe culoarul lor). */
function buyAtEachBarracks(sim: Simulation, slot: number, id: BarracksUpgradeId): void {
  for (const lane of laneTargets(slot)) expect(sim.buy(slot, id, lane)).toBe(true);
}

/** Așteaptă valul următor și întoarce unitățile lui, pe culoare (baza spre care duce fiecare culoar pe care a venit cineva). */
function nextWave(sim: Simulation, slot: number): Map<number, UnitKind[]> {
  const before = new Set(sim.units.map((u) => u.id));
  const wave = sim.wave;
  while (sim.wave === wave) sim.step(SIM_DT);
  const lanes = new Map<number, UnitKind[]>();
  for (const u of sim.units) {
    if (u.owner !== slot || before.has(u.id)) continue;
    lanes.set(u.targetBase, [...(lanes.get(u.targetBase) ?? []), u.kind]);
  }
  return lanes;
}

/** Dărâmă o baracă (fără să primească cineva aur), ca după un atac. */
function razeBarracks(sim: Simulation, slot: number, lane: number): void {
  Object.assign(sim.barracksOf(slot, lane)!, { hp: 0, alive: false });
}

/** Cucerește culoarele unei cetăți (toate, sau doar unul): turnurile și baraca dintre ele. De acum castelul poate fi atacat. */
function breach(sim: Simulation, slot: number, lane?: number): void {
  for (const b of sim.players[slot].barracks) {
    if (lane !== undefined && b.lane !== lane) continue;
    razeTowers(sim, slot, b.gate);
    razeBarracks(sim, slot, b.lane);
  }
}

/** Curtea unei cetăți: locul din jurul castelului, până la barăci. */
const COURTYARD = BASE.gateDistance - BARRACKS.radius;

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
      // Calculatorul poate cumpăra ceva la o baracă înainte de primul val: „Conscription” și primul nivel de tier aduc
      // câte un soldat în plus pe culoarul ei.
      const extra = sim.players[slot].barracks.reduce((sum, b) => sum + b.levels.levy + b.levels.tier, 0);
      expect(sim.unitCount(slot)).toBe(3 * 6 + extra + 3 * 6 * sim.players[slot].reinforcements);
    }
    // Pe fiecare culoar: trei pedestrași, doi arcași și un preot.
    expect(sim.unitCount(3)).toBe(3 * 6);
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
    for (let i = 0; i < 20; i++) sim.buy(HUMAN, 'fortify');
    expect(me.levels.fortify).toBe(UPGRADE_BY_ID.fortify.maxLevel);
    expect(sim.upgradeCost(HUMAN, 'fortify')).toBeNull();
    expect(sim.buy(HUMAN, 'fortify')).toBe(false);
  });

  it('Fortify Castle costă cât Forged Weapons și Tempered Armor: apărarea e o alegere la fel de bună ca atacul', () => {
    for (let level = 0; level < UPGRADE_BY_ID.fortify.maxLevel; level++) {
      expect(UPGRADE_BY_ID.fortify.cost(level)).toBe(UPGRADE_BY_ID.attack.cost(level));
      expect(UPGRADE_BY_ID.armor.cost(level)).toBe(UPGRADE_BY_ID.attack.cost(level));
    }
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

  it('cu Fortify Castle, soldații și eroul care luptă lângă cetatea lor iau mai puține daune; departe de ea, la fel ca înainte', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: HUMAN, humanSlots: [0, 1, 2, 3], seed: 7, formationEvent: 'off' });
    const { castle, gates, levels } = sim.players[HUMAN];
    /** Cât pierde un soldat (sau eroul) dintr-o lovitură de aproape, la atâta distanță de castelul lui, pe culoarul spre centru. */
    const hitAt = (distance: number, kind: 'melee' | 'hero' = 'melee') => {
      sim.units.length = 0;
      const { dir } = gates.find((g) => g.lane === (HUMAN + 2) % 4)!;
      const [x, y] = [castle.x + dir.x * distance, castle.y + dir.y * distance];
      const mine = sim.spawnUnit(HUMAN, kind, x, y);
      const foe = sim.spawnUnit((HUMAN + 1) % 4, 'melee', x + 12, y);
      for (const u of [mine, foe]) u.stats = { ...u.stats, speed: 0 };
      foe.cooldown = 0;
      foe.retargetIn = 0;
      for (let i = 0; i < 30 && mine.hp === mine.maxHp; i++) sim.step(SIM_DT);
      expect(mine.hp, `${kind}, la ${distance}`).toBeLessThan(mine.maxHp);
      return mine.maxHp - mine.hp;
    };
    const plain = hitAt(185);
    const plainHero = hitAt(185, 'hero');
    const far = CASTLE_WRATH.laneReach + 60;
    expect(hitAt(far)).toBeCloseTo(plain, 5);
    for (const level of [1, UPGRADE_BY_ID.fortify.maxLevel]) {
      levels.fortify = level;
      const guarded = plain * (1 - EFFECTS.fortifyGuardPerLevel * level);
      expect(hitAt(185), `nivelul ${level}, în fața porții`).toBeCloseTo(guarded, 5);
      expect(hitAt(CASTLE_WRATH.laneReach - 40), `nivelul ${level}, pe culoar`).toBeCloseTo(guarded, 5);
      expect(hitAt(far), `nivelul ${level}, departe`).toBeCloseTo(plain, 5);
      expect(hitAt(185, 'hero'), `nivelul ${level}, eroul`).toBeCloseTo(plainHero * (1 - EFFECTS.fortifyGuardPerLevel * level), 5);
    }
    expect(EFFECTS.fortifyGuardPerLevel).toBeGreaterThan(0);
    // Cine și-a pierdut castelul nu mai are ce cetate să apere.
    castle.alive = false;
    expect(hitAt(185), 'fără castel').toBeCloseTo(plain, 5);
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

  it('Upgrade Barracks deblochează unitățile grele (Tier 2) și mașinile de asediu (Tier 3), plus încă o unitate grea', () => {
    const sim = newSim();
    sim.players[HUMAN].gold = 10_000;
    buyAtEachBarracks(sim, HUMAN, 'tier');
    run(sim, 4);
    const mine = () => sim.units.filter((u) => u.owner === HUMAN);
    expect(mine().filter((u) => u.kind === 'heavy')).toHaveLength(3);
    expect(mine().filter((u) => u.kind === 'siege')).toHaveLength(0);
    buyAtEachBarracks(sim, HUMAN, 'tier');
    const before = new Set(mine().map((u) => u.id));
    const wave = sim.wave;
    while (sim.wave === wave) sim.step(SIM_DT);
    const fresh = mine().filter((u) => !before.has(u.id));
    // Pe fiecare din cele 3 culoare: o mașină de asediu și două unități grele.
    expect(fresh.filter((u) => u.kind === 'siege')).toHaveLength(3);
    expect(fresh.filter((u) => u.kind === 'heavy')).toHaveLength(6);
  });

  it('Conscription: ordinea e fixă, iar după fiecare bloc așteaptă tier-ul barăcii (cavaleria la Tier 2, asediul la Tier 3)', () => {
    expect(LEVY_ORDER).toEqual([
      'melee', 'ranged', 'priest', 'melee', 'ranged',
      'heavy', 'melee', 'ranged', 'priest', 'heavy',
      'siege', 'melee', 'ranged', 'priest', 'heavy', 'siege',
    ]);
    const sim = newSim();
    sim.players[HUMAN].gold = 100_000;
    const [lane] = laneTargets(HUMAN);
    const costs: number[] = [];
    const buyLevy = (times: number) => {
      for (let i = 0; i < times; i++) {
        costs.push(sim.upgradeCost(HUMAN, 'levy', lane)!);
        expect(sim.buy(HUMAN, 'levy', lane)).toBe(true);
      }
    };
    /** Câte unități de fiecare tip aduce următorul val pe culoarul barăcii, peste valul de bază (fără upgrade-uri). */
    const extraOnLane = () => {
      const base = waveComposition(sim.wave);
      const kinds = nextWave(sim, HUMAN).get(lane)!;
      const count = (kind: UnitKind) => kinds.filter((k) => k === kind).length;
      return {
        melee: count('melee') - base.melee,
        ranged: count('ranged') - base.ranged,
        priest: count('priest') - base.priest,
        heavy: count('heavy'),
        siege: count('siege'),
      };
    };

    // Tier 1: pedestraș, arcaș, preot, pedestraș, arcaș; apoi e blocat până când baraca ajunge la Tier 2.
    buyLevy(5);
    expect(sim.upgradeCost(HUMAN, 'levy', lane)).toBeNull();
    expect(sim.upgradeLocked(HUMAN, 'levy', lane)).toBe(1);
    expect(sim.buy(HUMAN, 'levy', lane)).toBe(false);
    expect(extraOnLane()).toEqual({ melee: 2, ranged: 2, priest: 1, heavy: 0, siege: 0 });

    // Tier 2: cavalerie, pedestraș, arcaș, preot, cavalerie; apoi blocat până la Tier 3.
    expect(sim.buy(HUMAN, 'tier', lane)).toBe(true);
    expect(sim.upgradeLocked(HUMAN, 'levy', lane)).toBeNull();
    buyLevy(5);
    expect(sim.upgradeLocked(HUMAN, 'levy', lane)).toBe(2);
    // Unitățile grele: una de la Tier 2, două de la Conscription.
    expect(extraOnLane()).toEqual({ melee: 3, ranged: 3, priest: 2, heavy: 1 + 2, siege: 0 });

    // Tier 3: asediu, pedestraș, arcaș, preot, cavalerie, asediu; apoi nivel maxim.
    expect(sim.buy(HUMAN, 'tier', lane)).toBe(true);
    buyLevy(6);
    expect(sim.upgradeLevel(HUMAN, 'levy', lane)).toBe(UPGRADE_BY_ID.levy.maxLevel);
    expect(sim.upgradeCost(HUMAN, 'levy', lane)).toBeNull();
    expect(sim.upgradeLocked(HUMAN, 'levy', lane)).toBeNull();
    // Tier 3: două unități grele și o mașină de asediu; Conscription: încă trei grele și două mașini.
    expect(extraOnLane()).toEqual({ melee: 4, ranged: 4, priest: 3, heavy: 2 + 3, siege: 1 + 2 });

    // Prețul = prețul unității (soldat sau preot 50, cavalerie 100, asediu 135) + 35 pentru fiecare nivel deja cumpărat la baracă.
    expect(costs).toEqual([50, 85, 120, 155, 190, 275, 260, 295, 330, 415, 485, 435, 470, 505, 590, 660]);
  });

  it('Reinforcements e o abilitate gratuită: un val în plus, apoi se reîncarcă', () => {
    const sim = newSim();
    const me = sim.players[HUMAN];
    expect(sim.reinforceCooldown(HUMAN)).toBe(REINFORCEMENTS.firstReady);
    expect(sim.callReinforcements(HUMAN)).toBe(false);
    sim.time = REINFORCEMENTS.firstReady;
    const gold = me.gold;
    expect(sim.callReinforcements(HUMAN)).toBe(true);
    expect(me.gold).toBe(gold);
    expect(me.reinforcements).toBe(1);
    expect(sim.unitCount(HUMAN)).toBe(3 * 6);
    expect(sim.takeEvents()).toContainEqual({ type: 'reinforcements', slot: HUMAN });
    expect(sim.reinforceCooldown(HUMAN)).toBe(REINFORCEMENTS.cooldown);
    expect(sim.callReinforcements(HUMAN)).toBe(false);
    // Fiecare jucător are reîncărcarea lui.
    const other = sim.players.find((p) => p.slot !== HUMAN)!;
    expect(sim.reinforceCooldown(other.slot)).toBe(0);
    // Se reîncarcă mai repede decât Castle Wrath.
    expect(REINFORCEMENTS.cooldown).toBeLessThan(CASTLE_WRATH.cooldown);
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
      const total = (levels: Record<string, number>) => Object.values(levels).reduce((a, b) => a + b, 0);
      const atBarracks = p.barracks.map((b) => total(b.levels));
      if (p.isHuman) expect([total(p.levels), ...atBarracks]).toEqual([0, 0, 0, 0]);
      else {
        expect(total(p.levels)).toBeGreaterThan(0);
        // La barăci cumpără pe rând, câte un nivel la fiecare: niciun culoar nu rămâne mult în urmă.
        expect(Math.max(...atBarracks) - Math.min(...atBarracks)).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe('counter-e', () => {
  it('triunghiul clasic: infanteria bate cavaleria, cavaleria bate arcașii, arcașii bat infanteria', () => {
    expect(counterMultiplier('infantry', 'cavalry')).toBe(STRONG);
    expect(counterMultiplier('cavalry', 'archer')).toBe(STRONG);
    expect(counterMultiplier('archer', 'infantry')).toBe(STRONG);
    expect(counterMultiplier('cavalry', 'infantry')).toBe(WEAK);
    expect(counterMultiplier('archer', 'cavalry')).toBe(WEAK);
    expect(counterMultiplier('infantry', 'archer')).toBe(WEAK);
    expect(counterMultiplier('infantry', 'infantry')).toBe(1);
  });

  it('mașinile de asediu sunt slabe în fața cavaleriei, iar săgețile le fac puțin rău', () => {
    expect(weakAgainst('siege')).toContain('cavalry');
    expect(counterMultiplier('archer', 'siege')).toBeLessThan(1);
    expect(strongAgainst('cavalry')).toEqual(['archer', 'priest', 'siege']);
  });

  it('fiecare clasă bate ceva și e bătută de ceva; preoții doar ajută armata, deci nu bat pe nimeni', () => {
    for (const cls of Object.keys(COUNTERS) as (keyof typeof COUNTERS)[]) {
      if (cls === 'priest') expect(strongAgainst(cls)).toEqual([]);
      else expect(strongAgainst(cls).length, cls).toBeGreaterThan(0);
      expect(weakAgainst(cls).length, cls).toBeGreaterThan(0);
    }
  });

  it('fiecare unitate are o clasă: călăreții sunt cavalerie, Huscarl-ul e infanterie', () => {
    for (const civ of CIVS) for (const kind of UNIT_KINDS) expect(civ.units[kind].unitClass).toBeDefined();
    expect(CIVS.find((c) => c.id === 'romani')!.units.heavy.unitClass).toBe('cavalry');
    expect(CIVS.find((c) => c.id === 'vikingi')!.units.heavy.unitClass).toBe('infantry');
  });

  it('daunele în luptă țin cont de counter-e, iar castelele primesc bonusul de clădire', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 3 });
    // Un arcaș egiptean trage într-un legionar roman, în mijlocul hărții (departe de castele).
    const archer = sim.spawnUnit(2, 'ranged', 600, 620);
    const legionary = sim.spawnUnit(0, 'melee', 600, 500);
    archer.cooldown = 0;
    archer.retargetIn = 0;
    let hits = 0;
    for (let i = 0; i < 3 / SIM_DT && hits === 0; i++) {
      const before = legionary.hp;
      sim.step(SIM_DT);
      if (legionary.hp < before) {
        hits++;
        const expected = sim.unitDamage(archer) * Simulation.armorMultiplier(sim.armorOf(legionary)) * STRONG;
        expect(before - legionary.hp).toBeCloseTo(expected, 5);
      }
    }
    expect(hits).toBe(1);
    expect(Simulation.damageMultiplier('siege', sim.players[1].castle, 4)).toBe(4);
  });
});

describe('mișcarea unităților', () => {
  const newSim = () => new Simulation({ civs: CIVS4, humanSlot: -1, seed: 11 });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };

  it('atacă cel mai apropiat inamic pe care îl vede', () => {
    const sim = newSim();
    const me = sim.spawnUnit(0, 'melee', MID, MID);
    const near = sim.spawnUnit(1, 'melee', MID + 80, MID);
    sim.spawnUnit(3, 'melee', MID, MID - 100);
    me.retargetIn = 0;
    sim.step(SIM_DT);
    expect(me.target).toBe(near);
  });

  it('cel mai apropiat poate fi și un castel (după ce un culoar al cetății a fost cucerit)', () => {
    const sim = newSim();
    breach(sim, 1);
    const c = sim.players[1].castle;
    const me = sim.spawnUnit(0, 'melee', c.x - c.radius - 20, c.y);
    sim.spawnUnit(2, 'melee', c.x - c.radius - 130, c.y + 10);
    me.retargetIn = 0;
    sim.step(SIM_DT);
    expect(me.target).toBe(c);
  });

  it('mașinile de asediu aleg clădirile, chiar dacă o unitate e mai aproape', () => {
    const sim = newSim();
    const c = sim.players[1].castle;
    const siege = sim.spawnUnit(0, 'siege', c.x - c.radius - 160, c.y);
    sim.spawnUnit(2, 'melee', c.x - c.radius - 185, c.y);
    const next = () => {
      siege.retargetIn = 0;
      sim.step(SIM_DT);
      return siege.target;
    };
    // Pe culoarul din mijloc, baraca e cea mai apropiată clădire, dar o apără turnurile de lângă ea.
    const b = sim.barracksOf(1, 3)!;
    expect(sim.players[1].towers.filter((t) => t.gate === b.gate)).toContain(next());
    razeTowers(sim, 1, b.gate);
    expect(next()).toBe(b);
    breach(sim, 1);
    expect(next()).toBe(c);
  });

  it('o unitate trasă pe alt culoar continuă pe culoarul unde a ajuns', () => {
    const sim = newSim();
    // O unitate a bazei de jos (2), pe culoarul ei spre stânga (baza 3)...
    const u = sim.spawnUnit(2, 'melee', 600, F);
    expect(u.targetBase).toBe(3);
    // ...ajunge, urmărind un inamic, pe culoarul din mijloc al bazei din dreapta (1).
    u.x = 1250;
    u.y = MID;
    run(sim, 0.3);
    expect(u.targetBase).toBe(1);
    expect(u.path[u.path.length - 1]).toBe(NODES[1]);
  });

  it('o unitate trasă pe un culoar spre o bază distrusă merge mai departe pe el, nu se întoarce', () => {
    const sim = newSim();
    const castle = sim.players[0].castle;
    castle.hp = 0;
    castle.alive = false;
    (sim as unknown as { destroyCastle(slot: number, by: number): void }).destroyCastle(0, 2);
    // O unitate a bazei de jos (2), trecută de centru spre stânga (baza 3)...
    const u = sim.spawnUnit(2, 'melee', 700, MID);
    u.path = [NODES[CENTER_NODE], NODES[3]];
    u.segmentStart = NODES[CENTER_NODE];
    u.waypoint = 1;
    u.targetBase = 3;
    // ...a urmărit un inamic pe culoarul dintre centru și baza distrusă de sus (0).
    u.x = MID;
    u.y = 600;
    run(sim, 0.3);
    expect(u.path[0]).toBe(NODES[0]);
    expect(u.path).not.toContain(NODES[CENTER_NODE]);
    expect([1, 3]).toContain(u.targetBase);
  });

  it('când cade un castel, unitățile care merg pe culoar nu se întorc din drum', () => {
    const fallen = 0;
    const to = CASTLE_POS[fallen];
    for (const owner of [1, 2, 3]) {
      const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 4, formationEvent: 'off' });
      Object.assign(sim, { spawnWave: () => undefined, ais: [] });
      // Câte un soldat în mai multe locuri, pe fiecare culoar care duce la castelul acela.
      const lanes = LANE_EDGES.filter((e) => e.includes(fallen)).map(([a, b]) => NODES[a === fallen ? b : a]);
      const soldiers = lanes.flatMap((from) =>
        [0.15, 0.3, 0.45].map((k) => sim.spawnUnit(owner, 'melee', from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k)),
      );
      expect(soldiers).toHaveLength(9);
      const walk = (seconds: number) => {
        const from = soldiers.map((u) => ({ x: u.x, y: u.y }));
        run(sim, seconds);
        return soldiers.map((u, i) => ({ x: u.x - from[i].x, y: u.y - from[i].y }));
      };
      const before = walk(0.5);
      sim.debugDestroy(sim.players[fallen].castle, owner);
      const after = walk(1.5);
      soldiers.forEach((u, i) => {
        const [a, b] = [before[i], after[i]];
        const where = `soldatul ${i} al jucătorului ${owner}, spre baza ${u.targetBase}`;
        expect(Math.hypot(a.x, a.y), where).toBeGreaterThan(20);
        expect(Math.hypot(b.x, b.y), where).toBeGreaterThan(60);
        // Direcția de mers rămâne aceeași (cosinusul unghiului dintre cele două deplasări).
        expect((a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y)), where).toBeGreaterThan(0.95);
      });
    }
  });

  it('cu două castele vecine rămase, se atacă pe toate 3 direcțiile, iar ruta lungă merge pe margine până la capăt', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 11, formationEvent: 'off' });
    // Rămân doar baza de sus (0) și cea din dreapta (1), una lângă alta.
    for (const slot of [2, 3]) {
      const castle = sim.players[slot].castle;
      castle.hp = 0;
      castle.alive = false;
      (sim as unknown as { destroyCastle(slot: number, by: number): void }).destroyCastle(slot, 0);
    }
    while (sim.wave < 1) sim.step(SIM_DT);
    const routes = (slot: number) =>
      new Set(sim.units.filter((u) => u.owner === slot).map((u) => [NODES.indexOf(u.segmentStart), ...u.path.map((p) => NODES.indexOf(p))].join('-')));
    // Baza 0: direct prin colțul 4; prin centru; și pe lângă bazele distruse 3 și 2, pe margine (7-3-6-2-5-1).
    expect(routes(0)).toEqual(new Set(['0-4-1', '0-8-1', '0-7-3-6-2-5-1']));
    expect(routes(1)).toEqual(new Set(['1-4-0', '1-8-0', '1-5-2-6-3-7-0']));
    // Unitățile de pe ruta lungă nu taie prin centru pe drum.
    const long = sim.units.filter((u) => u.owner === 0 && u.path[0] === NODES[7]);
    expect(long.length).toBeGreaterThan(0);
    for (let i = 0; i < 40 / SIM_DT; i++) {
      sim.step(SIM_DT);
      for (const u of long) if (u.alive) expect(u.path).not.toContain(NODES[CENTER_NODE]);
    }
  }, 60_000);

  it('dacă baza opusă e distrusă, valurile de pe mijloc merg pe rând la stânga și la dreapta', () => {
    const sim = newSim();
    // Distrugem castelul de jos (opusul bazei de sus) înainte de primul val.
    const castle = sim.players[2].castle;
    castle.hp = 0;
    castle.alive = false;
    (sim as unknown as { destroyCastle(slot: number, by: number): void }).destroyCastle(2, 0);
    const middleTargets = (minId: number) =>
      new Set(sim.units.filter((u) => u.owner === 0 && u.id > minId && u.path[0] === NODES[CENTER_NODE]).map((u) => u.targetBase));
    const nextWave = () => {
      const minId = Math.max(0, ...sim.units.map((u) => u.id));
      const wave = sim.wave;
      while (sim.wave === wave) sim.step(SIM_DT);
      return middleTargets(minId);
    };
    const first = nextWave();
    const second = nextWave();
    const third = nextWave();
    expect(first.size).toBe(1);
    expect(second.size).toBe(1);
    const [a] = first;
    const [b] = second;
    expect(new Set([a, b])).toEqual(new Set([1, 3]));
    expect([...third]).toEqual([a]);
  });

  it('un singur nivel de dificultate: toți jucătorii au statisticile civilizației lor (x1)', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: 2, seed: 5 });
    run(sim, 3.5);
    expect(sim.units.length).toBeGreaterThan(0);
    for (const u of sim.units) {
      expect(u.stats).toBe(sim.players[u.owner].civ.units[u.kind]);
      expect(u.maxHp).toBe(u.stats.hp);
    }
    for (const p of sim.players) {
      expect(p.castle.maxHp).toBe(CASTLE.hp * (1 + EFFECTS.fortifyHpPerLevel * p.levels.fortify));
      expect(sim.income(p.slot)).toBe(ECONOMY.baseIncome + ECONOMY.incomePerTrade * p.levels.trade);
    }
  });
});

describe('calculatorul', () => {
  const allAi = (personality: Personality, seed = 21) =>
    new Simulation({ civs: CIVS4, humanSlot: -1, seed, personalities: [personality, personality, personality, personality] });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };

  it('urmează un plan: calculatorul economic începe cu Trade Routes, cel agresiv cu Forged Weapons', () => {
    const eco = allAi('economic');
    run(eco, 0.2);
    for (const p of eco.players) expect(p.levels.trade, p.civ.name).toBe(1);
    const aggro = allAi('aggressive', 22);
    run(aggro, 0.2);
    for (const p of aggro.players) expect(p.levels.attack + p.barracks.filter((b) => b.levels.levy === 1).length, p.civ.name).toBe(1);
  });

  it('stilul e la întâmplare: în meciuri diferite, același imperiu îl primește pe fiecare, nu mereu pe cel la care e bun', () => {
    const seen = new Map<CivId, Set<string>>(CIVS4.map((c) => [c, new Set()]));
    for (let seed = 1; seed <= 40; seed++) {
      const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed });
      // Într-un meci, fiecare calculator joacă altfel.
      expect(new Set(sim.players.map((p) => p.personality)).size).toBe(4);
      for (const p of sim.players) seen.get(p.civ.id)!.add(p.personality!);
    }
    for (const [civ, styles] of seen) expect(styles.size, civ).toBe(PERSONALITIES.length);
  });

  it('nici împărțirea imperiilor nu le leagă de un stil: și la „Watch AI match”, și contra calculatorului, oricare joacă oricum', () => {
    const MATCHES = 600;
    // Ca în joc: aceeași sămânță împarte întâi imperiile, apoi, în simulare, stilurile.
    for (const chosen of [[null, null, null, null], [null, null, 'romani', null]] as (CivId | null)[][]) {
      const played = new Map<CivId, Map<Personality, number>>();
      for (let seed = 1; seed <= MATCHES; seed++) {
        const sim = new Simulation({ civs: pickCivs(chosen, seed), humanSlot: chosen.findIndex((c) => c !== null), seed });
        for (const { civ, personality } of sim.players) {
          if (!personality) continue;
          const styles = played.get(civ.id) ?? played.set(civ.id, new Map()).get(civ.id)!;
          styles.set(personality, (styles.get(personality) ?? 0) + 1);
        }
      }
      expect(played.size).toBe(chosen.includes('romani') ? 3 : 4);
      for (const [civ, styles] of played) {
        const all = [...styles.values()].reduce((a, b) => a + b, 0);
        for (const style of PERSONALITIES) {
          const share = (styles.get(style) ?? 0) / all;
          expect(share, `${civ}, ${style}`).toBeGreaterThan(0.18);
          expect(share, `${civ}, ${style}`).toBeLessThan(0.32);
        }
      }
    }
  });

  it('imperiile: cele alese rămân, iar celelalte locuri primesc la întâmplare din cele nealese', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const civs = pickCivs([null, 'daci', null, 'daci'], seed);
      expect([civs[1], civs[3]]).toEqual(['daci', 'daci']);
      expect(new Set([...civs, 'daci']).size).toBe(3);
      expect(pickCivs([null, 'daci', null, 'daci'], seed)).toEqual(civs);
      seen.add(`${civs[0]} ${civs[2]}`);
    }
    // Trei imperii rămase pe două locuri: toate cele șase așezări apar.
    expect(seen.size).toBe(6);
    // Civilizația de test nu o primește nimeni din oficiu, chiar dacă o alege cineva.
    expect(new Set(pickCivs(['atlanti', null, null, null], 5)).size).toBe(4);
    expect(pickCivs([null, null, null, null], 5)).not.toContain('atlanti');
  });

  it('fiecare stil se vede din ce cumpără în primele minute', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 23, personalities: PERSONALITIES, formationEvent: 'off' });
    run(sim, 150);
    const bought = Object.fromEntries(
      sim.players.map((p) => [p.personality!, { ...p.levels, levy: p.barracks.reduce((n, b) => n + b.levels.levy, 0) }]),
    ) as Record<Personality, CastleLevels & { levy: number }>;
    const others = (style: Personality) => PERSONALITIES.filter((p) => p !== style);
    for (const p of others('aggressive')) expect(bought.aggressive.attack, `Forged Weapons, agresiv contra ${p}`).toBeGreaterThan(bought[p].attack);
    for (const p of others('defensive')) expect(bought.defensive.fortify, `Fortify Castle, defensiv contra ${p}`).toBeGreaterThan(bought[p].fortify);
    for (const p of others('economic')) expect(bought.economic.trade, `Trade Routes, economic contra ${p}`).toBeGreaterThan(bought[p].trade);
    expect(Math.abs(bought.balanced.attack - bought.balanced.armor), 'echilibratul, arme și armuri la fel').toBeLessThanOrEqual(1);
  });

  it('când și-a terminat lista, cumpără și upgrade-urile rămase la castel, în loc să strângă aur degeaba', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 23, personalities: PERSONALITIES, formationEvent: 'off' });
    for (const p of sim.players) {
      Object.assign(p.levels, { attack: UPGRADE_BY_ID.attack.maxLevel, armor: UPGRADE_BY_ID.armor.maxLevel });
      for (const b of p.barracks) b.levels = { tier: UPGRADE_BY_ID.tier.maxLevel, levy: UPGRADE_BY_ID.levy.maxLevel };
      p.gold = 20_000;
    }
    run(sim, 40);
    for (const p of sim.players) {
      expect(p.levels.fortify, `Fortify Castle, ${p.personality}`).toBe(UPGRADE_BY_ID.fortify.maxLevel);
      expect(p.levels.trade, `Trade Routes, ${p.personality}`).toBe(UPGRADE_BY_ID.trade.maxLevel);
    }
  });

  it('când baza e atacată, cumpără întâi pentru apărare', () => {
    const sim = allAi('economic');
    const me = sim.players[0];
    me.gold = 5000;
    me.castle.hp = me.castle.maxHp * 0.5;
    for (let i = 0; i < 9; i++) sim.spawnUnit(1, 'melee', me.castle.x - 80 + i * 20, me.castle.y + 90);
    run(sim, 0.1);
    expect(sim.aiFor(0)!.defending).toBe(true);
    expect(me.levels.fortify).toBe(1);
    expect(me.levels.trade).toBe(0);
  });

  it('la un atac mare cheamă imediat Reinforcements, dacă abilitatea e gata', () => {
    const sim = allAi('balanced');
    const me = sim.players[0];
    sim.time = REINFORCEMENTS.firstReady + 5;
    for (let i = 0; i < 14; i++) sim.spawnUnit(1, 'melee', me.castle.x - 130 + i * 20, me.castle.y + 110);
    run(sim, 0.1);
    expect(me.reinforcements).toBe(1);
  });

  it('vitezele sunt realiste: asediul e cel mai lent, cavaleria cea mai rapidă, armura grea încetinește', () => {
    for (const civ of PLAYABLE_CIVS) {
      const u = civ.units;
      expect(u.siege.speed, civ.name).toBeLessThan(Math.min(u.melee.speed, u.ranged.speed, u.heavy.speed));
      if (u.heavy.unitClass === 'cavalry') expect(u.heavy.speed, civ.name).toBeGreaterThan(Math.max(u.melee.speed, u.ranged.speed));
    }
    const byId = (id: CivId) => PLAYABLE_CIVS.find((c) => c.id === id)!.units;
    expect(byId('romani').melee.speed).toBeLessThan(byId('daci').melee.speed);
    expect(byId('vikingi').heavy.speed).toBeLessThan(byId('vikingi').melee.speed);
  });
});

describe('barăcile', () => {
  const HUMAN = 2;
  /** Jucătorul de jos e om (nu cumpără nimic singur); culoarele lui: spre stânga (3), spre dreapta (1) și prin mijloc (0). */
  const newSim = (seed = 11) => new Simulation({ civs: CIVS4, humanSlot: HUMAN, seed, formationEvent: 'off' });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };
  /** Câți soldați aduce pe un culoar valul dat, fără upgrade-uri. */
  const waveSize = (wave: number) => Object.values(waveComposition(wave)).reduce((a, b) => a + b, 0);
  const BASE_WAVE = waveSize(0);

  it('fiecare culoar are o baracă pe mijlocul lui, între cele două turnuri ale porții, cu loc de trecere pe ambele părți', () => {
    const sim = newSim();
    const widest = Math.max(...PLAYABLE_CIVS.flatMap((c) => UNIT_KINDS.map((k) => c.units[k].radius)));
    for (const p of sim.players) {
      expect(p.barracks.map((b) => b.lane).sort()).toEqual(laneTargets(p.slot).sort());
      for (const b of p.barracks) {
        const [t1, t2] = p.towers.filter((t) => t.gate === b.gate);
        expect(b.x).toBeCloseTo((t1.x + t2.x) / 2);
        expect(b.y).toBeCloseTo((t1.y + t2.y) / 2);
        // Baraca stă chiar pe drumul culoarului ei.
        const next = NODES[laneRoute(p.slot, b.lane)[1]];
        expect(distToSegment(b, p.castle, next)).toBeCloseTo(0);
        for (const t of [t1, t2]) {
          const gap = Math.hypot(t.x - b.x, t.y - b.y) - t.radius - b.radius;
          expect(gap).toBeGreaterThan(2 * widest);
          // Și pe dinafară, între turn și marginea terenului, încape cel mai lat erou.
          expect(onWalkableGround(t, t.radius + 2 * widest)).toBe(true);
        }
      }
    }
  });

  it('ce cumperi la o baracă vine doar pe culoarul ei', () => {
    const sim = newSim();
    sim.players[HUMAN].gold = 10_000;
    expect(sim.buy(HUMAN, 'levy', 3)).toBe(true);
    expect(sim.buy(HUMAN, 'tier', 0)).toBe(true);
    expect(sim.takeEvents()).toContainEqual({ type: 'upgrade', slot: HUMAN, id: 'levy', level: 1, lane: 3 });
    expect(sim.players[HUMAN].barracks.map((b) => [b.lane, b.levels.tier, b.levels.levy]).sort()).toEqual([[0, 1, 0], [1, 0, 0], [3, 0, 1]]);
    // Interfața arată dinainte ce trimite fiecare baracă la valul următor.
    const promised = new Map(laneTargets(HUMAN).map((l) => [l, sim.nextWaveKinds(HUMAN, l)]));
    const wave = nextWave(sim, HUMAN);
    expect(wave).toEqual(promised);
    expect(wave.get(1)).toHaveLength(BASE_WAVE);
    expect(wave.get(3)).toHaveLength(BASE_WAVE + 1);
    expect(wave.get(0)).toHaveLength(BASE_WAVE + 1);
    expect(wave.get(0)).toContain('heavy');
  });

  it('upgrade-urile unei barăci se cumpără doar la o baracă a ta, iar cele ale castelului nu țin de vreun culoar', () => {
    const sim = newSim();
    sim.players[HUMAN].gold = 10_000;
    // Fără culoar, sau spre propria bază (acolo nu duce niciun culoar).
    for (const lane of [undefined, HUMAN, 7]) {
      expect(sim.upgradeCost(HUMAN, 'tier', lane)).toBeNull();
      expect(sim.buy(HUMAN, 'tier', lane)).toBe(false);
    }
    expect(sim.players[HUMAN].gold).toBe(10_000);
    expect(sim.buy(HUMAN, 'attack', 3)).toBe(true);
    expect(sim.takeEvents()).toContainEqual({ type: 'upgrade', slot: HUMAN, id: 'attack', level: 1 });
  });

  it('după ce îi cad turnurile, inamicii o atacă; distrusă, aduce aur celui care a dărâmat-o', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    const b = sim.barracksOf(1, HUMAN)!;
    razeTowers(sim, 1, b.gate);
    // Un berbec al jucătorului de jos vine pe culoarul spre baza din dreapta.
    const dir = sim.players[1].gates[b.gate].dir;
    const u = sim.spawnUnit(HUMAN, 'siege', b.x + dir.x * 120, b.y + dir.y * 120);
    u.hp = u.maxHp = 1e6;
    run(sim, 6);
    expect(u.target).toBe(b);
    expect(b.hp).toBeLessThan(b.maxHp);
    b.hp = 1;
    const gold = sim.players[HUMAN].gold;
    run(sim, 6);
    expect(b.alive).toBe(false);
    expect(sim.takeEvents()).toContainEqual({ type: 'barracksDestroyed', slot: 1, lane: HUMAN, by: HUMAN });
    expect(sim.players[HUMAN].stats.barracksDestroyed).toBe(1);
    expect(sim.players[HUMAN].gold).toBeGreaterThanOrEqual(gold + ECONOMY.barracksBounty);
  });

  it('distrusă, trimite valuri mai rar: unul din BARRACKS.ruinedWaveEvery, din castel, cu tot ce s-a cumpărat la ea', () => {
    const sim = newSim();
    sim.players[HUMAN].gold = 10_000;
    sim.buy(HUMAN, 'levy', 3);
    while (sim.wave < 2) sim.step(SIM_DT);
    razeBarracks(sim, HUMAN, 3);
    const c = sim.players[HUMAN].castle;
    expect(BARRACKS.ruinedWaveEvery).toBeGreaterThan(1);
    for (let round = 0; round < 2; round++) {
      // Interfața arată dinainte ce și când trimite, oricâte valuri mai sunt până atunci; celelalte barăci trimit la fiecare val.
      const promised = sim.nextWaveKinds(HUMAN, 3);
      for (let missed = 0; missed < BARRACKS.ruinedWaveEvery; missed++) {
        const last = missed === BARRACKS.ruinedWaveEvery - 1;
        const wait = sim.nextWaveIn(HUMAN, 3);
        expect(wait).toBeCloseTo(sim.nextWaveAt - sim.time + (BARRACKS.ruinedWaveEvery - 1 - missed) * WAVE_INTERVAL, 5);
        expect(sim.nextWaveIn(HUMAN, 1)).toBeCloseTo(sim.nextWaveAt - sim.time, 5);
        for (const u of sim.units) u.alive = false;
        const wave = nextWave(sim, HUMAN);
        expect([...wave.keys()].sort(), `valul ${missed + 1}`).toEqual(last ? [0, 1, 3] : [0, 1]);
        if (!last) continue;
        expect(wave.get(3)).toEqual(promised);
        expect(promised).toHaveLength(waveSize(sim.wave - 1) + 1);
        const group = sim.units.filter((u) => u.owner === HUMAN && u.targetBase === 3);
        expect(group.every((u) => Math.hypot(u.x - c.x, u.y - c.y) < COURTYARD)).toBe(true);
      }
    }
  });

  it('se reclădește cu aur, în timp, și își păstrează soldații și tier-ul', () => {
    const sim = newSim();
    const me = sim.players[HUMAN];
    me.gold = 10_000;
    sim.nextWaveAt = Infinity;
    sim.buy(HUMAN, 'tier', 1);
    sim.buy(HUMAN, 'levy', 1);
    // În picioare, nu e nimic de reclădit.
    expect(sim.rebuildCost(HUMAN, 1)).toBeNull();
    expect(sim.rebuild(HUMAN, 1)).toBe(false);
    breach(sim, HUMAN, 1);
    const b = sim.barracksOf(HUMAN, 1)!;
    // La o baracă distrusă nu se cumpără nimic altceva.
    expect(sim.upgradeCost(HUMAN, 'levy', 1)).toBeNull();
    expect(sim.rebuildCost(HUMAN, 1)).toBe(BARRACKS.rebuildCost);
    me.gold = BARRACKS.rebuildCost - 1;
    expect(sim.rebuild(HUMAN, 1)).toBe(false);
    expect(sim.rebuildLeft(HUMAN, 1)).toBeNull();

    me.gold = BARRACKS.rebuildCost;
    sim.takeEvents();
    expect(sim.rebuild(HUMAN, 1)).toBe(true);
    expect(sim.takeEvents()).toEqual([{ type: 'rebuildStarted', slot: HUMAN, lane: 1 }]);
    expect(me.gold).toBe(0);
    expect(sim.rebuildLeft(HUMAN, 1)).toBeCloseTo(BARRACKS.rebuildTime, 5);
    // Se plătește o singură dată, iar până la capăt castelul rămâne descoperit.
    me.gold = 10_000;
    expect(sim.rebuildCost(HUMAN, 1)).toBeNull();
    expect(sim.rebuild(HUMAN, 1)).toBe(false);
    run(sim, BARRACKS.rebuildTime - 1);
    expect(sim.rebuildLeft(HUMAN, 1)).toBeCloseTo(1, 1);
    expect([b.alive, sim.attackable(b), sim.castleExposed(HUMAN)]).toEqual([false, false, true]);

    run(sim, 1.1);
    expect([b.alive, b.hp, sim.castleExposed(HUMAN)]).toEqual([true, b.maxHp, false]);
    expect(sim.rebuildLeft(HUMAN, 1)).toBeNull();
    expect(b.levels).toEqual({ tier: 1, levy: 1 });
    expect(sim.takeEvents().filter((e) => e.type === 'barracksRebuilt')).toEqual([{ type: 'barracksRebuilt', slot: HUMAN, lane: 1 }]);
    // Și trimite iar la fiecare val.
    for (let i = 0; i < 2; i++) {
      sim.nextWaveAt = sim.time + 1;
      expect(nextWave(sim, HUMAN).get(1)).toHaveLength(waveSize(sim.wave - 1) + 2);
    }
  });

  it('se poate reclădi și cu inamici lângă ruine: ei n-o pot opri, iar cine e pe ruine se dă la o parte de la început', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    sim.players[HUMAN].gold = BARRACKS.rebuildCost;
    breach(sim, HUMAN, 0);
    const b = sim.barracksOf(HUMAN, 0)!;
    // Un soldat chiar pe ruine și o mașină de asediu care le are în rază.
    const soldier = sim.spawnUnit(0, 'melee', b.x + 3, b.y);
    const catapult = sim.spawnUnit(0, 'siege', b.x, b.y - 200);
    for (const u of [soldier, catapult]) {
      u.stats = { ...u.stats, speed: 0, damage: 0 };
      u.hp = u.maxHp = 1e9;
    }
    expect(sim.rebuild(HUMAN, 0)).toBe(true);
    run(sim, 1);
    expect(b.alive).toBe(false);
    expect(Math.hypot(soldier.x - b.x, soldier.y - b.y)).toBeGreaterThanOrEqual(b.radius + soldier.radius - 0.01);
    run(sim, BARRACKS.rebuildTime - 0.9);
    expect(b.alive).toBe(true);
    expect(b.hp).toBe(b.maxHp);
    // De acum o pot ataca din nou (turnurile de lângă ea nu se refac).
    soldier.retargetIn = catapult.retargetIn = 0;
    sim.step(SIM_DT);
    expect([soldier.target, catapult.target]).toEqual([b, b]);
  });

  it('dacă valul pleacă după ce s-a terminat reclădirea, vine de la baracă, fără să mai aștepte rândul ruinelor', () => {
    const sim = newSim();
    while (sim.wave < 1) sim.step(SIM_DT);
    sim.players[HUMAN].gold = BARRACKS.rebuildCost;
    razeBarracks(sim, HUMAN, 3);
    const b = sim.barracksOf(HUMAN, 3)!;
    sim.rebuild(HUMAN, 3);
    b.rebuiltAt = sim.nextWaveAt + WAVE_INTERVAL / 2;
    expect(sim.nextWaveIn(HUMAN, 3)).toBeCloseTo(sim.nextWaveAt + WAVE_INTERVAL - sim.time, 5);
    expect(nextWave(sim, HUMAN).has(3)).toBe(false);
    for (const u of sim.units) u.alive = false;
    const promised = sim.nextWaveKinds(HUMAN, 3);
    expect(nextWave(sim, HUMAN).get(3)).toEqual(promised);
    expect(b.alive).toBe(true);
  });

  it('reclădită și dărâmată iar înainte să trimită vreun val, nu-și pierde rândul', () => {
    const sim = newSim();
    while (sim.wave < 1) sim.step(SIM_DT);
    razeBarracks(sim, HUMAN, 3);
    for (let i = 1; i < BARRACKS.ruinedWaveEvery; i++) expect(nextWave(sim, HUMAN).has(3)).toBe(false);
    // Acum le vine rândul și ruinelor.
    sim.players[HUMAN].gold = BARRACKS.rebuildCost;
    sim.rebuild(HUMAN, 3);
    const b = sim.barracksOf(HUMAN, 3)!;
    b.rebuiltAt = sim.time;
    sim.step(SIM_DT);
    expect(b.alive).toBe(true);
    razeBarracks(sim, HUMAN, 3);
    expect(nextWave(sim, HUMAN).has(3)).toBe(true);
  });

  it('când cade castelul, reclădirea începută se oprește', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    sim.players[1].gold = BARRACKS.rebuildCost;
    breach(sim, 1, 3);
    expect(sim.rebuild(1, 3)).toBe(true);
    sim.debugDestroy(sim.players[1].castle, HUMAN);
    run(sim, BARRACKS.rebuildTime + 1);
    expect(sim.barracksOf(1, 3)!.alive).toBe(false);
    expect(sim.rebuildLeft(1, 3)).toBeNull();
    expect(sim.takeEvents().some((e) => e.type === 'barracksRebuilt')).toBe(false);
  });

  it('Reinforcements vine și pe culoarul cu baraca distrusă, din castel, fără să schimbe rândul valurilor ei', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    sim.time = REINFORCEMENTS.firstReady;
    razeBarracks(sim, HUMAN, 3);
    const c = sim.players[HUMAN].castle;
    expect(sim.callReinforcements(HUMAN)).toBe(true);
    const mine = sim.units.filter((u) => u.owner === HUMAN);
    for (const lane of laneTargets(HUMAN)) {
      const group = mine.filter((u) => u.targetBase === lane);
      expect(group).toHaveLength(BASE_WAVE);
      // Restul ies prin fața barăcilor lor.
      const inside = group.every((u) => Math.hypot(u.x - c.x, u.y - c.y) < COURTYARD);
      expect(inside, `culoarul ${lane}`).toBe(lane === 3);
    }
    expect(sim.barracksOf(HUMAN, 3)!.wavesMissed).toBe(0);
  });

  it('eroul nu poate fi trimis pe culoarul cu baraca distrusă, nici cât se reclădește; pe celelalte, da', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    const me = sim.players[HUMAN];
    me.gold = 10_000;
    razeBarracks(sim, HUMAN, 3);
    expect(sim.buyHero(HUMAN, 3, 0)).toBe(false);
    expect(sim.rebuild(HUMAN, 3)).toBe(true);
    expect(sim.buyHero(HUMAN, 3, 0)).toBe(false);
    expect(me.gold).toBe(10_000 - BARRACKS.rebuildCost);
    expect(sim.heroOf(HUMAN, 0)).toBeUndefined();
    run(sim, BARRACKS.rebuildTime + 0.1);
    expect(sim.buyHero(HUMAN, 3, 0)).toBe(true);
    expect(sim.heroOf(HUMAN, 0)!.targetBase).toBe(3);
  });

  it('cine ajunge de pe alt culoar pe unul cu baraca distrusă merge mai departe pe el, și eroul', () => {
    // Pe culoarul din mijloc (spre baza 0), față de castel: la ruine, lângă ele (sub turn) și mai departe.
    const spots = [[-10, -BASE.gateDistance + 20], [BARRACKS.radius + BASE.gatePassage - 6, -BASE.gateDistance], [-10, -BASE.groundRadius], [-10, -350]];
    for (const kind of ['melee', 'hero'] as const) {
      for (const [x, y] of spots) {
        const sim = newSim();
        sim.nextWaveAt = Infinity;
        razeBarracks(sim, HUMAN, 0);
        const c = sim.players[HUMAN].castle;
        // Pornit spre baza din stânga (3), a ajuns, după un inamic, pe culoarul din mijloc.
        const u = sim.spawnUnit(HUMAN, kind, c.x - 100, c.y);
        Object.assign(u, { path: laneRoute(HUMAN, 3).slice(1).map((n) => NODES[n]), waypoint: 0, targetBase: 3, segmentStart: NODES[HUMAN] });
        [u.x, u.y] = [c.x + x, c.y + y];
        run(sim, 3);
        const where = `${kind}, de la ${x}, ${y}`;
        expect(u.y, where).toBeLessThan(c.y + y - 60);
        expect(Math.abs(u.x - c.x), where).toBeLessThan(LANE_WIDTH / 2);
        // Până la capătul culoarului, nu spre baza lui de la început.
        expect(u.targetBase, where).toBe(0);
      }
    }
  });

  it('cu baza opusă căzută, cei rămași pe culoarul din mijloc se împart la stânga și la dreapta, iar valurile își țin rândul', () => {
    const sim = newSim();
    sim.debugDestroy(sim.players[0].castle, 1);
    const c = sim.players[HUMAN].castle;
    /** Trimite un val și întoarce partea spre care a luat-o, din centru, cel din mijloc. */
    const waveSide = () => {
      sim.nextWaveAt = sim.time;
      const wave = nextWave(sim, HUMAN);
      sim.nextWaveAt = Infinity;
      return [1, 3].find((l) => wave.get(l)!.length === 2 * BASE_WAVE);
    };
    const first = waveSide();
    razeBarracks(sim, HUMAN, 0);
    const strays = [-20, 0, 20].map((x) => {
      const u = sim.spawnUnit(HUMAN, 'melee', c.x + x, c.y - BASE.groundRadius);
      return Object.assign(u, { path: laneRoute(HUMAN, 3).slice(1).map((n) => NODES[n]), waypoint: 0, targetBase: 3, segmentStart: NODES[HUMAN] });
    });
    sim.step(SIM_DT);
    expect(new Set(strays.map((u) => u.targetBase))).toEqual(new Set([1, 3]));
    for (const u of strays) expect(u.path[0]).toBe(NODES[CENTER_NODE]);
    Object.assign(sim.barracksOf(HUMAN, 0)!, { hp: BARRACKS.hp, alive: true });
    expect(first).toBeDefined();
    expect(waveSide()).toBe(4 - first!);
  });

  it('cât timp cetatea e asediată, valurile se adună în curte, apoi ies pe lângă baracă', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    const c = sim.players[HUMAN].castle;
    const enemy = sim.spawnUnit(0, 'melee', c.x + 20, c.y - BASE.siegeRadius + 10);
    expect(sim.besieged(HUMAN)).toBe(true);
    sim.nextWaveAt = sim.time;
    sim.step(SIM_DT);
    const mine = () => sim.units.filter((u) => u.owner === HUMAN);
    expect(mine()).toHaveLength(3 * BASE_WAVE);
    for (const u of mine()) expect(Math.hypot(u.x - c.x, u.y - c.y)).toBeLessThan(COURTYARD);
    enemy.alive = false;
    sim.nextWaveAt = Infinity;
    // Niciun soldat nu rămâne blocat în spatele propriei barăci.
    run(sim, 8);
    expect(sim.besieged(HUMAN)).toBe(false);
    for (const u of mine()) expect(Math.hypot(u.x - c.x, u.y - c.y)).toBeGreaterThan(BASE.groundRadius);
  });

  it('la asediu, și un val mare se adună tot în curte, apoi iese întreg', () => {
    for (const type of [null, ...FORMATION_IDS]) {
      const sim = newSim();
      const me = sim.players[HUMAN];
      for (const b of me.barracks) b.levels = { tier: 2, levy: LEVY_ORDER.length };
      me.formation = type;
      sim.wave = 30;
      const c = me.castle;
      sim.spawnUnit(0, 'melee', c.x + 20, c.y - BASE.siegeRadius + 10);
      sim.nextWaveAt = sim.time;
      sim.step(SIM_DT);
      sim.nextWaveAt = Infinity;
      const mine = sim.units.filter((u) => u.owner === HUMAN);
      expect(mine).toHaveLength(3 * (waveSize(30) + 3 + LEVY_ORDER.length));
      const far = () => mine.map((u) => Math.hypot(u.x - c.x, u.y - c.y));
      expect(Math.max(...far()), `${type}`).toBeLessThan(COURTYARD);
      for (const u of sim.units) if (u.owner !== HUMAN) u.alive = false;
      run(sim, 25);
      expect(Math.min(...far()), `${type}`).toBeGreaterThan(BASE.groundRadius);
    }
  }, 30_000);

  it('un val nu apare peste inamicii de pe culoarul lui: dacă sunt în fața barăcii, se adună în curte', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    const c = sim.players[HUMAN].castle;
    // Pe culoarul din mijloc (spre baza 0), dincolo de raza de asediu, dar pe locul unde s-ar aduna valul.
    const far = BASE.siegeRadius + 10;
    const foe = sim.spawnUnit(0, 'melee', c.x, c.y - far);
    expect(sim.besieged(HUMAN)).toBe(false);
    sim.nextWaveAt = sim.time;
    sim.step(SIM_DT);
    expect(foe.alive).toBe(true);
    for (const lane of laneTargets(HUMAN)) {
      const group = sim.units.filter((u) => u.owner === HUMAN && u.targetBase === lane);
      expect(group).toHaveLength(BASE_WAVE);
      expect(group.every((u) => Math.hypot(u.x - c.x, u.y - c.y) < COURTYARD), `culoarul ${lane}`).toBe(lane === 0);
    }
  });

  it('și o formație iese din curte pe lângă baracă, fără să se oprească în spatele ei', () => {
    for (const [type, extra] of FORMATION_IDS.flatMap((t) => [[t, 4], [t, 8]] as const)) {
      const sim = newSim();
      const me = sim.players[HUMAN];
      for (const b of me.barracks) b.levels.levy = extra;
      me.formation = type;
      const c = me.castle;
      sim.spawnUnit(0, 'melee', c.x + 20, c.y - BASE.siegeRadius + 10);
      sim.nextWaveAt = sim.time;
      sim.step(SIM_DT);
      sim.nextWaveAt = Infinity;
      // Fără inamici pe hartă, ca să vedem doar mersul.
      const mine = sim.units.filter((u) => u.owner === HUMAN);
      for (const u of sim.units) if (u.owner !== HUMAN) u.alive = false;
      expect(mine).toHaveLength(3 * (BASE_WAVE + extra));
      run(sim, 5);
      for (const u of mine) expect(Math.hypot(u.x - c.x, u.y - c.y), `${type} +${extra}`).toBeGreaterThan(BASE.groundRadius);
      // Și merg mai departe tot în formație.
      expect(mine.every((u) => u.formation !== null), type).toBe(true);
    }
  });

  it('de oriunde din cetatea proprie, unitățile ies singure (nu se blochează în turnuri sau în colțul dintre turn și zid)', () => {
    const units: [CivId, UnitKind][] = [['romani', 'melee'], ['romani', 'siege'], ['vikingi', 'heavy'], ['romani', 'hero'], ['daci', 'hero'], ['vikingi', 'hero']];
    for (const [civ, kind] of units) {
      const r = CIVS.find((x) => x.id === civ)!.units[kind].radius;
      // Unghiul și distanța față de castel: în curte, între castel și zidul din spate (90°), și între porți, pe marginea terenului.
      const inCourt = [50, 65, 90, 115, 130, 180, -45, -90].map((deg) => [deg, 115]);
      const onEdge = [-165, -130, -75, -45, -15, 20].map((deg) => [deg, BASE.groundRadius - r - 1]);
      for (const [deg, from] of [...inCourt, ...onEdge]) {
        for (const through of [false, true]) {
          const sim = new Simulation({ civs: ['romani', 'daci', civ, 'vikingi'], humanSlot: HUMAN, seed: 11, formationEvent: 'off' });
          sim.nextWaveAt = Infinity;
          const c = sim.players[HUMAN].castle;
          const a = (deg * Math.PI) / 180;
          const u = sim.spawnUnit(HUMAN, kind, c.x + Math.cos(a) * from, c.y + Math.sin(a) * from);
          if (through) {
            // Drumul trece prin cetatea lui, spre culoarul din partea cealaltă.
            const lane = Math.cos(a) > 0 ? 3 : 1;
            Object.assign(u, { path: laneRoute(HUMAN, lane).map((n) => NODES[n]), waypoint: 0, targetBase: lane, segmentStart: { x: u.x, y: u.y } });
          }
          let left = false;
          for (let t = 0; t < 30 && !left; t += SIM_DT) {
            sim.step(SIM_DT);
            left = Math.hypot(u.x - c.x, u.y - c.y) > BASE.groundRadius + r;
          }
          expect(left, `${civ} ${kind}, ${deg}°, la ${from}${through ? ', prin cetate' : ''}`).toBe(true);
        }
      }
    }
  }, 30_000);

  it('un apărător ajunge la inamicul de partea cealaltă a unui turn (nu rămâne lipit de turn)', () => {
    // Unde e apărătorul și unde e inamicul (nemișcat), față de castel; poarta din mijloc e la -140 pe y.
    const cases: [string, Vec, Vec][] = [
      ['pe lângă turn, dinspre baracă', { x: -40, y: -140 }, { x: -90, y: -140 }],
      ['pe lângă turn, din curte', { x: -40, y: -90 }, { x: -95, y: -140 }],
      ['printre turn și marginea terenului', { x: -93, y: -141 }, { x: 20, y: -219 }],
      ['în colțul dintre turnul din spate și zid', { x: -69, y: -51 }, { x: -121, y: 77 }],
    ];
    const units: [CivId, UnitKind][] = [['daci', 'melee'], ['vikingi', 'heavy'], ['romani', 'hero'], ['daci', 'hero'], ['vikingi', 'hero']];
    for (const [where, from, to] of cases) {
      for (const [civ, kind] of units) {
        const sim = new Simulation({ civs: ['romani', 'egipteni', civ, 'vikingi'], humanSlot: HUMAN, seed: 5, formationEvent: 'off' });
        sim.nextWaveAt = Infinity;
        const c = sim.players[HUMAN].castle;
        const u = sim.spawnUnit(HUMAN, kind, c.x + from.x, c.y + from.y);
        const enemy = sim.spawnUnit(1, 'melee', c.x + to.x, c.y + to.y);
        for (const x of [u, enemy]) x.hp = x.maxHp = 1e9;
        enemy.stats = { ...enemy.stats, speed: 0, damage: 0 };
        let hit = false;
        for (let t = 0; t < 10 && !hit; t += SIM_DT) {
          sim.step(SIM_DT);
          hit = u.attackFlash > 0;
        }
        expect(hit, `${where}: ${civ} ${kind}`).toBe(true);
      }
    }
  });

  it('cad odată cu castelul, fără aur pentru nimeni; la cetatea căzută nu se mai cumpără și nu se mai reclădește nimic', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    const p = sim.players[1];
    breach(sim, 1, 3);
    p.gold = 10_000;
    p.castle.hp = 1;
    const u = sim.spawnUnit(HUMAN, 'melee', p.castle.x - p.castle.radius - 8, p.castle.y);
    u.hp = u.maxHp = 1e6;
    run(sim, 3);
    expect(p.castle.alive).toBe(false);
    expect(p.barracks.every((b) => !b.alive && b.hp === 0)).toBe(true);
    expect(sim.players[HUMAN].stats.barracksDestroyed).toBe(0);
    expect(sim.takeEvents().some((e) => e.type === 'barracksDestroyed')).toBe(false);
    expect(sim.rebuildCost(1, HUMAN)).toBeNull();
    expect(sim.rebuild(1, HUMAN)).toBe(false);
  });

  it('calculatorul reclădește o baracă distrusă când are aur, chiar cu inamici lângă ruine', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    razeBarracks(sim, 0, 1);
    const b = sim.barracksOf(0, 1)!;
    const enemy = sim.spawnUnit(1, 'melee', b.x + 60, b.y);
    enemy.stats = { ...enemy.stats, speed: 0, damage: 0 };
    enemy.hp = enemy.maxHp = 1e6;
    sim.players[0].gold = BARRACKS.rebuildCost;
    run(sim, 2);
    expect(sim.rebuildLeft(0, 1)).not.toBeNull();
    run(sim, BARRACKS.rebuildTime);
    expect(b.alive).toBe(true);
  });

  it('sub asediu, calculatorul se apără întâi, apoi reclădește baraca distrusă', () => {
    const sim = newSim();
    sim.nextWaveAt = Infinity;
    const { castle, levels } = sim.players[0];
    razeBarracks(sim, 0, 1);
    castle.hp = castle.maxHp / 2;
    const enemies = Array.from({ length: 10 }, (_, i) => sim.spawnUnit(1, 'melee', castle.x - 60 + 12 * i, castle.y - 100));
    for (const u of enemies) Object.assign(u, { stats: { ...u.stats, speed: 0, damage: 0 }, hp: 1e9, maxHp: 1e9 });
    sim.players[0].gold = BARRACKS.rebuildCost;
    run(sim, 2);
    expect(levels.fortify).toBe(1);
    expect(sim.rebuildLeft(0, 1)).toBeNull();
    for (const u of enemies) u.alive = false;
    sim.players[0].gold = BARRACKS.rebuildCost;
    run(sim, 2);
    expect(sim.rebuildLeft(0, 1)).not.toBeNull();
  });

  it('calculatorul trimite eroul doar de la o baracă în picioare; fără niciuna, trece la pasul următor din plan', () => {
    for (const ruined of [[1], [1, 2, 3]]) {
      const sim = newSim();
      sim.nextWaveAt = Infinity;
      // Cel mai slăbit inamic e în dreapta (1), deci pe acolo ar pleca eroul.
      sim.players[1].castle.hp = 1;
      const ai = sim.aiFor(0)!;
      Object.assign(ai, { opening: ['hero', 'attack'], step: 0 });
      expect(ai.chooseLane(sim)).toBe(1);
      sim.players[0].gold = 10_000;
      for (const lane of ruined) {
        razeBarracks(sim, 0, lane);
        // Plătită deja, ca să nu strângă aur pentru ea.
        expect(sim.rebuild(0, lane)).toBe(true);
      }
      run(sim, 3);
      const hero = sim.heroOf(0, 0);
      if (ruined.length === 3) expect(hero).toBeUndefined();
      else expect([2, 3]).toContain(hero!.targetBase);
      expect(sim.players[0].levels.attack, `${ruined}`).toBeGreaterThan(0);
    }
  });
});

describe('cetățile: turnuri, barăci, castel și zidul din spate', () => {
  const newSim = () => new Simulation({ civs: CIVS4, humanSlot: -1, seed: 11 });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };

  it('fiecare cetate are o poartă pentru fiecare culoar, cu câte două turnuri, de o parte și de alta a culoarului', () => {
    const sim = newSim();
    for (const p of sim.players) {
      expect(p.gates).toHaveLength(3);
      expect(p.towers).toHaveLength(6);
      for (let g = 0; g < 3; g++) expect(p.towers.filter((t) => t.gate === g)).toHaveLength(2);
      for (const t of p.towers) {
        expect(t.hp).toBe(TOWER.hp);
        // Turnul stă pe terenul cetății, unde poate fi atacat.
        expect(onWalkableGround(t)).toBe(true);
      }
    }
    // Porțile bazei de sus: spre cele două colțuri de sus și spre centru.
    const dirs = baseGates(0).map((g) => [Math.round(g.dir.x), Math.round(g.dir.y)]);
    expect(dirs).toEqual(expect.arrayContaining([[1, 0], [-1, 0], [0, 1]]));
  });

  it('se atacă pe rând: întâi ambele turnuri ale unui culoar, apoi baraca dintre ele, apoi castelul', () => {
    for (const kind of UNIT_KINDS) {
      const sim = new Simulation({ civs: CIVS4, humanSlots: [0, 1, 2, 3], humanSlot: 0, seed: 11, formationEvent: 'off' });
      sim.nextWaveAt = Infinity;
      const p = sim.players[1];
      const b = sim.barracksOf(1, 3)!;
      const [t1, t2] = p.towers.filter((t) => t.gate === b.gate);
      const sides = p.towers.filter((t) => t.gate !== b.gate);
      // Un soldat care nu moare vine pe culoarul din mijloc. Turnurile culoarelor de pe margini nu-l interesează.
      const u = sim.spawnUnit(3, kind, b.x - 60, b.y);
      u.hp = u.maxHp = 1e9;
      const fallen: string[] = [];
      const all = [p.castle, ...p.towers, ...p.barracks];
      for (let t = 0; t < 60 && p.castle.alive; t += SIM_DT) {
        const target = u.target;
        if (target?.isBuilding && target.alive) {
          expect(sim.attackable(target), `${kind}: ${target.type}`).toBe(true);
          target.hp = Math.min(target.hp, 1);
        }
        const before = all.filter((x) => x.alive);
        sim.step(SIM_DT);
        if (!p.castle.alive) fallen.push('castle');
        else for (const x of before) if (!x.alive) fallen.push(x === t1 || x === t2 ? 'tower' : x.type);
      }
      expect(fallen, kind).toEqual(['tower', 'tower', 'barracks', 'castle']);
      expect(sides.every((t) => t.alive), kind).toBe(true);
    }
  });

  it('un turn în picioare apără baraca și castelul, iar o baracă reclădită apără din nou castelul', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: 1, seed: 11, formationEvent: 'off' });
    sim.nextWaveAt = Infinity;
    const p = sim.players[1];
    const b = sim.barracksOf(1, 3)!;
    // Câte un turn dărâmat la fiecare poartă nu deschide nimic.
    for (const g of [0, 1, 2]) p.towers.find((t) => t.gate === g)!.alive = false;
    expect([...p.barracks, p.castle].some((x) => sim.attackable(x))).toBe(false);
    // Un arcaș cu castelul și baraca în rază trage în turnul rămas.
    const archer = sim.spawnUnit(0, 'ranged', b.x + b.radius + 12, b.y);
    archer.hp = archer.maxHp = 1e9;
    const target = () => {
      archer.retargetIn = 0;
      sim.step(SIM_DT);
      return archer.target;
    };
    const last = p.towers.find((t) => t.gate === b.gate && t.alive)!;
    expect(target()).toBe(last);
    last.alive = false;
    expect(sim.gateOpen(1, b.gate)).toBe(true);
    expect([sim.attackable(b), sim.castleExposed(1)]).toEqual([true, false]);
    expect(target()).toBe(b);
    razeBarracks(sim, 1, 3);
    expect(sim.castleExposed(1)).toBe(true);
    expect(target()).toBe(p.castle);
    // Reclădită (aici, direct), castelul nu mai poate fi atacat: arcașul se întoarce la ea.
    Object.assign(b, { hp: b.maxHp, alive: true });
    expect([sim.attackable(b), sim.castleExposed(1)]).toEqual([true, false]);
    expect(target()).toBe(b);
  });

  it('zidul e doar în spatele castelului, pe partea fără culoar, între cele două turnuri de acolo', () => {
    for (const [slot, c] of CASTLE_POS.entries()) {
      const back = backOf(c);
      const at = (angle: number, d: number) => {
        const a = Math.atan2(back.y, back.x) + angle;
        return { x: c.x + Math.cos(a) * d, y: c.y + Math.sin(a) * d };
      };
      const gates = baseGates(slot);
      for (const side of [-1, 1]) {
        const end = at(side * BACK_WALL.halfAngle, BACK_WALL.radius);
        expect(Math.min(...gates.flatMap((g) => g.towers).map((t) => dist2(t, end)))).toBeCloseTo(0);
      }
      for (const g of gates) expect(g.dir.x * back.x + g.dir.y * back.y).toBeLessThan(0.01);
      // În curte se poate merge până la zid, dincolo de el nu; în față, până la marginea terenului.
      for (const k of [-0.95, -0.5, 0, 0.5, 0.95]) {
        const a = k * BACK_WALL.halfAngle;
        const face = BACK_WALL.radius - BASE.wallHalfThickness;
        expect(onWalkableGround(at(a, face - 1))).toBe(true);
        expect(onWalkableGround(at(a, face + 1))).toBe(false);
        // Cine e împins în zid rămâne de partea lui, lângă locul unde era.
        const pushed = clampToWalkable(at(a, face + 2), 5);
        expect(dist2(pushed, at(a, face - 5))).toBeLessThan(0.01);
        expect(onWalkableGround(at(Math.PI + a, BASE.groundRadius - 1))).toBe(true);
      }
      // Lângă capătul zidului, cine vine dinspre culoar nu e trecut prin zid, dincolo de el.
      for (const side of [-1, 1]) {
        const out = at(side * (BACK_WALL.halfAngle - 0.03), BASE.groundRadius - 6);
        const back1 = clampToWalkable(out, 5);
        expect(onWalkableGround(back1, 5)).toBe(true);
        expect(dist2(back1, out)).toBeLessThan(10);
      }
    }
  });

  it('cine a ajuns în cetatea inamică găsește mereu ceva de atacat, oriunde ar fi', () => {
    // Orice amestec de turnuri dărâmate (dar cu castelul încă apărat), de jur împrejurul castelului și lângă zidul din spate.
    for (let mask = 0; mask < 64; mask++) {
      const sim = new Simulation({ civs: CIVS4, humanSlots: [0, 1, 2, 3], humanSlot: 0, seed: 11, formationEvent: 'off' });
      sim.nextWaveAt = Infinity;
      const p = sim.players[2];
      p.towers.forEach((t, i) => (t.alive = !(mask & (1 << i))));
      const units = [0, 60, 120, 180, 240, 300].flatMap((deg) =>
        [70, 125].map((d) => sim.spawnUnit(0, 'melee', p.castle.x + Math.cos((deg * Math.PI) / 180) * d, p.castle.y + Math.sin((deg * Math.PI) / 180) * d)),
      );
      for (const u of units) u.retargetIn = 0;
      sim.step(SIM_DT);
      for (const u of units) expect(u.target?.isBuilding && sim.attackable(u.target), `turnuri ${mask.toString(2)}`).toBe(true);
    }
  });

  it('unitățile nu calcă pe iarbă: rămân pe culoare, în piața din centru sau pe terenul cetăților', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 3 });
    let checked = 0;
    for (let i = 0; i < (4 * 60) / SIM_DT; i++) {
      sim.step(SIM_DT);
      if (i % 15 !== 0) continue;
      for (const u of sim.units) {
        expect(onWalkableGround(u, u.radius - 0.01)).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
    // 4 minute de joc durează în jur de 5 secunde (limita implicită a unui test), deci îi dăm mai mult timp.
  }, 60_000);

  it('o unitate împinsă pe iarbă e adusă înapoi pe culoar', () => {
    const sim = newSim();
    // Între culoarul din mijloc și cel de pe margine, departe de orice drum.
    const u = sim.spawnUnit(0, 'melee', (MID + F) / 2, (M + MID) / 2);
    sim.step(SIM_DT);
    expect(onWalkableGround(u, u.radius - 0.01)).toBe(true);
    expect(onWalkableGround(CENTER)).toBe(true);
  });

  it('turnurile trag în inamici, iar distrugerea unui turn aduce aur', () => {
    // Jucătorul 0 e om, ca să nu-și cheltuie aurul singur în timpul testului.
    const sim = new Simulation({ civs: CIVS4, humanSlot: 0, seed: 11 });
    const t = sim.players[1].towers[0];
    const enemy = sim.spawnUnit(0, 'melee', t.x - t.radius - 30, t.y);
    enemy.hp = 1e6;
    enemy.maxHp = 1e6;
    run(sim, 3);
    expect(enemy.hp).toBeLessThan(1e6);
    const gold = sim.players[0].gold;
    t.hp = 1;
    run(sim, 2);
    expect(t.alive).toBe(false);
    expect(sim.takeEvents().some((e) => e.type === 'towerDestroyed' && e.slot === 1 && e.by === 0)).toBe(true);
    expect(sim.players[0].gold).toBeGreaterThanOrEqual(gold + ECONOMY.towerBounty);
  });

  it('Fortify Castle întărește și turnurile și barăcile', () => {
    const sim = newSim();
    sim.players[0].gold = 10000;
    razeBarracks(sim, 0, 2);
    sim.buy(0, 'fortify');
    for (const t of sim.players[0].towers) expect(t.maxHp).toBeCloseTo(TOWER.hp * 1.25);
    // Și baraca distrusă primește viața maximă nouă (cu ea se întoarce când e reclădită), dar nu se ridică singură.
    for (const b of sim.players[0].barracks) expect([b.maxHp, b.hp]).toEqual([BARRACKS.hp * 1.25, b.lane === 2 ? 0 : BARRACKS.hp * 1.25]);
  });

  it('când castelul cade, turnurile rămase stau în picioare, trag mai departe și aduc aur celui care le dărâmă', () => {
    // Jucătorul 1 e om, ca să nu-și cheltuie aurul singur în timpul testului.
    const sim = new Simulation({ civs: CIVS4, humanSlot: 1, seed: 11, formationEvent: 'off' });
    razeTowers(sim, 0, 0);
    const castle = sim.players[0].castle;
    castle.hp = 0;
    castle.alive = false;
    (sim as unknown as { destroyCastle(slot: number, by: number): void }).destroyCastle(0, 2);
    expect(sim.towersAlive(0)).toBe(4);
    // Nu se mai refac (Fortify cere castelul), dar trag în continuare.
    sim.players[0].levels.fortify = 3;
    const t = sim.players[0].towers.find((x) => x.alive)!;
    t.hp = 500;
    const enemy = sim.spawnUnit(1, 'melee', t.x - t.radius - 30, t.y);
    enemy.hp = 1e6;
    enemy.maxHp = 1e6;
    run(sim, 3);
    expect(enemy.hp).toBeLessThan(1e6);
    expect(t.hp).toBeLessThan(500);
    // Unitatea inamică îl atacă singură și primește recompensa pentru turn.
    expect(enemy.target).toBe(t);
    const gold = sim.players[1].gold;
    t.hp = 1;
    run(sim, 2);
    expect(t.alive).toBe(false);
    expect(sim.takeEvents().some((e) => e.type === 'towerDestroyed' && e.slot === 0 && e.by === 1)).toBe(true);
    expect(sim.players[1].gold).toBeGreaterThanOrEqual(gold + ECONOMY.towerBounty);
    // Pe grafic, jucătorul eliminat nu mai are apărare, chiar dacă i-au rămas turnuri.
    expect(sim.snapshot().players[0].defenses).toBe(0);
  });

  it('când castelul cade, armata lui rămâne pe hartă și luptă mai departe, dar fără valuri noi și fără aur', () => {
    const sim = newSim();
    while (sim.wave < 1) sim.step(SIM_DT);
    const army = sim.units.filter((u) => u.owner === 0);
    expect(army.length).toBeGreaterThan(0);
    const castle = sim.players[0].castle;
    castle.hp = 0;
    castle.alive = false;
    (sim as unknown as { destroyCastle(slot: number, by: number): void }).destroyCastle(0, 2);
    sim.step(SIM_DT);
    expect(army.every((u) => u.alive)).toBe(true);

    // Un soldat al jucătorului eliminat atacă inamicul de lângă el și îl ucide, dar nu mai primește aur.
    const gold = sim.players[0].gold;
    const kills = sim.players[0].kills;
    const mine = sim.spawnUnit(0, 'melee', MID, MID);
    const enemy = sim.spawnUnit(1, 'melee', MID + 12, MID);
    enemy.hp = 1;
    mine.retargetIn = 0;
    run(sim, 2);
    expect(enemy.alive).toBe(false);
    expect(sim.players[0].kills).toBeGreaterThan(kills);
    expect(sim.players[0].gold).toBe(gold);

    // Valurile următoare nu mai aduc unități noi pentru el.
    const before = new Set(sim.units.map((u) => u.id));
    const wave = sim.wave;
    while (sim.wave === wave) sim.step(SIM_DT);
    expect(sim.units.some((u) => u.owner === 0 && !before.has(u.id))).toBe(false);
  });
});

describe('Fortify Castle reface viața castelului', () => {
  it('fără upgrade nu se reface nimic; regenerarea (castel și turnuri) crește cu fiecare nivel și nu trece de maxim', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 11 });
    const p = sim.players[0];
    p.gold = 100000;
    const castle = p.castle;
    castle.hp = 1000;
    const regen = (sim as unknown as { regenCastle(p: unknown, dt: number): void }).regenCastle.bind(sim);
    regen(p, 1);
    expect(castle.hp).toBe(1000);
    sim.buy(0, 'fortify');
    castle.hp = 1000;
    regen(p, 1);
    expect(castle.hp).toBeCloseTo(1000 + EFFECTS.fortifyRegenPerLevel);
    sim.buy(0, 'fortify');
    sim.buy(0, 'fortify');
    expect(sim.castleRegen(0)).toBeCloseTo(3 * EFFECTS.fortifyRegenPerLevel);
    castle.hp = castle.maxHp - 1;
    regen(p, 10);
    expect(castle.hp).toBe(castle.maxHp);
    const [t, dead] = p.towers;
    t.hp = 100;
    dead.hp = 0;
    dead.alive = false;
    regen(p, 1);
    expect(t.hp).toBeCloseTo(100 + 3 * EFFECTS.fortifyTowerRegenPerLevel);
    expect(dead.hp).toBe(0);
  });
});

describe('cetățile țin la unitățile normale, cad la cavalerie și asediu', () => {
  it('pedestrașii și arcașii fac puține daune clădirilor; cavaleria și asediul fac mult mai multe', () => {
    const B = BUILDING_DAMAGE_BY_CLASS;
    expect(B.infantry).toBeLessThan(1);
    expect(B.archer).toBeLessThan(1);
    expect(B.cavalry).toBeGreaterThan(2);
    for (const civ of PLAYABLE_CIVS) expect(civ.units.siege.buildingMult, civ.name).toBeGreaterThanOrEqual(B.siege);
  });

  it('o lovitură de călăreț strică un turn mult mai tare decât una de pedestraș', () => {
    /** Daunele primei lovituri date turnului, raportate la daunele de bază ale unității. */
    const hitOnTower = (kind: 'melee' | 'heavy') => {
      const sim = new Simulation({ civs: CIVS4, humanSlot: 0, seed: 11 });
      const t = sim.players[1].towers[0];
      const u = sim.spawnUnit(0, kind, t.x - t.radius - 8, t.y);
      u.hp = u.maxHp = 1e6;
      for (let i = 0; i < 10 / SIM_DT && t.hp === t.maxHp; i++) sim.step(SIM_DT);
      return (t.maxHp - t.hp) / sim.unitDamage(u);
    };
    // Legionarul e infanterie, Equites e cavalerie (Romans).
    expect(hitOnTower('heavy') / hitOnTower('melee')).toBeCloseTo(BUILDING_DAMAGE_BY_CLASS.cavalry / BUILDING_DAMAGE_BY_CLASS.infantry, 5);
  });
});

describe('abilitatea castelului (Castle Wrath)', () => {
  // Fără evenimentul formațiilor: cu un om în joc, pop-up-ul ar opri jocul până alege.
  const human0 = () => new Simulation({ civs: CIVS4, humanSlot: 0, seed: 5, formationEvent: 'off' });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };

  it('nu se poate folosi la începutul meciului, apoi are cooldown', () => {
    const sim = human0();
    expect(sim.wrathCooldown(0)).toBe(CASTLE_WRATH.firstReady);
    expect(sim.castWrath(0)).toBe(false);
    sim.time = CASTLE_WRATH.firstReady;
    expect(sim.castWrath(0)).toBe(true);
    expect(sim.wrathCooldown(0)).toBe(CASTLE_WRATH.cooldown);
    expect(sim.castWrath(0)).toBe(false);
  });

  it('ucide inamicii din jurul cetății și de pe culoarele ei, dar nu și pe cei departe sau pe ai tăi', () => {
    const sim = human0();
    sim.time = CASTLE_WRATH.firstReady;
    const c = sim.players[0].castle;
    const [toCorner, , toCenter] = sim.players[0].gates;
    const near = sim.spawnUnit(1, 'melee', c.x + 60, c.y + 150);
    const onLane = sim.spawnUnit(2, 'melee', c.x + toCenter.dir.x * 350, c.y + toCenter.dir.y * 350);
    const onSideLane = sim.spawnUnit(3, 'ranged', c.x + toCorner.dir.x * 380, c.y + toCorner.dir.y * 380);
    const far = sim.spawnUnit(2, 'melee', MID, MID);
    const mine = sim.spawnUnit(0, 'melee', c.x, c.y + 100);
    const kills = sim.players[0].kills;
    expect(sim.enemiesInWrathZone(0)).toBe(3);
    expect(sim.castWrath(0)).toBe(true);
    expect([near.alive, onLane.alive, onSideLane.alive]).toEqual([false, false, false]);
    expect(far.alive).toBe(true);
    expect(mine.alive).toBe(true);
    expect(sim.players[0].kills).toBe(kills + 3);
    expect(sim.takeEvents()).toContainEqual({ type: 'wrath', slot: 0, killed: 3, survivors: [] });
  });

  it('calculatorul o folosește când un atac mare ajunge la cetate', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 21 });
    sim.time = CASTLE_WRATH.firstReady;
    const c = sim.players[0].castle;
    const attackers = Array.from({ length: 14 }, (_, i) => sim.spawnUnit(1, 'melee', c.x - 130 + i * 20, c.y + 160));
    run(sim, 1.1);
    expect(attackers.every((u) => !u.alive)).toBe(true);
    expect(sim.wrathCooldown(0)).toBeGreaterThan(CASTLE_WRATH.cooldown - 2);
  });
});

describe('eroii', () => {
  // Fără evenimentul formațiilor: cu un om în joc, pop-up-ul ar opri jocul până alege.
  const human0 = () => new Simulation({ civs: CIVS4, humanSlot: 0, seed: 5, formationEvent: 'off' });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };
  /** Toată experiența strânsă de eroul unui jucător: nivelele trecute plus cea spre nivelul următor. */
  const totalXp = (sim: Simulation, slot: number) => {
    const p = sim.players[slot];
    let total = p.heroes[0].xp;
    for (let l = 1; l < p.heroes[0].level; l++) total += heroXpToNext(l);
    return total;
  };
  /** Clar în raza din care eroul primește experiență de la armata lui, respectiv clar în afara ei. */
  const NEAR = HERO_LEVELS.allyXpRange / 2;
  const FAR = HERO_LEVELS.allyXpRange * 2;
  /** Un erou care stă pe loc și nu lovește pe nimeni, ca să ucidă doar restul armatei. */
  const idleHero = (sim: Simulation, slot: number, x: number, y: number) => {
    const hero = sim.spawnUnit(slot, 'hero', x, y);
    hero.path = [];
    hero.retargetIn = 1e9;
    return hero;
  };
  /** Un soldat al jucătorului 0 ucide un inamic în centrul hărții; întoarce câtă experiență i-a adus eroului. */
  const armyKill = (sim: Simulation) => {
    const before = totalXp(sim, 0);
    const ally = sim.spawnUnit(0, 'melee', MID, MID);
    const enemy = sim.spawnUnit(1, 'melee', MID + 12, MID);
    enemy.hp = 1;
    ally.retargetIn = 0;
    run(sim, 1.5);
    expect(enemy.alive).toBe(false);
    return totalXp(sim, 0) - before;
  };

  it('fiecare civilizație are doi eroi, fiecare cu o aură și două abilități', () => {
    for (const civ of CIVS) {
      expect(civ.heroes).toBe(HEROES[civ.id]);
      expect(civ.units.hero).toBe(civ.heroes[0].stats);
      expect(civ.units.hero2).toBe(civ.heroes[1].stats);
      expect(civ.units.hero.kind).toBe('hero');
      expect(civ.units.hero2.kind).toBe('hero2');
      for (const h of civ.heroes) expect(h.abilities).toHaveLength(2);
    }
    const names = PLAYABLE_CIVS.flatMap((c) => c.heroes.map((h) => h.short));
    expect(new Set(names).size).toBe(names.length);
  });

  it('se cumpără cu aur, pleacă pe culoarul ales; cât trăiește nu se poate cumpăra altul, iar așteptarea pornește la moarte', () => {
    const sim = human0();
    const p = sim.players[0];
    // Calculatoarele atacă baza, iar la o baracă distrusă nu se poate trimite erou: barăcile trebuie să țină până la capăt.
    for (const b of p.barracks) b.hp = b.maxHp = 1e9;
    expect(sim.buyHero(0, 1, 0)).toBe(false); // aur insuficient
    p.gold = 2000;
    expect(sim.buyHero(0, 0, 0)).toBe(false); // nu e un culoar al bazei 0
    expect(sim.buyHero(0, 2, 0)).toBe(true);
    expect(p.gold).toBe(2000 - HERO.cost);
    const hero = sim.heroOf(0, 0)!;
    expect(hero.stats.name).toBe('Julius Caesar');
    expect(hero.targetBase).toBe(2);
    expect(sim.takeEvents()).toContainEqual({ type: 'hero', slot: 0, hero: 0, lane: 2 });
    // Un singur erou odată: cât e în viață nu se poate cumpăra altul, dar nici nu curge vreo așteptare.
    expect(sim.heroCost(0, 0)).toBeNull();
    hero.buffs.push({ damageTaken: 0, until: 1e9 }); // să supraviețuiască sigur un minut
    run(sim, 60);
    expect(sim.heroOf(0, 0)).toBe(hero);
    expect(sim.heroCooldown(0, 0)).toBe(0);
    expect(sim.heroCost(0, 0)).toBeNull();
    expect(sim.buyHero(0, 1, 0)).toBe(false);
    // Așteptarea pornește abia când moare (și depinde de nivelul eroului).
    hero.hp = 0;
    hero.alive = false;
    run(sim, 0.1);
    const wait = heroRespawnTime(p.heroes[0].level);
    expect(sim.heroCooldown(0, 0)).toBeGreaterThan(wait - 1);
    expect(sim.heroCooldown(0, 0)).toBeLessThanOrEqual(wait);
    // Cât se așteaptă, eroul costă mai mult (vezi testul următor): cu doar prețul obișnuit, nu se poate cumpăra.
    p.gold = HERO.cost;
    expect(sim.buyHero(0, 1, 0)).toBe(false);
    run(sim, wait);
    expect(sim.buyHero(0, 1, 0)).toBe(true);
    // Merge spre culoarul din dreapta (prin colț), nu prin centru.
    run(sim, 3);
    expect(sim.heroOf(0, 0)!.x).toBeGreaterThan(sim.players[0].castle.x + 30);
  });

  it('eroul mort poate fi adus înapoi mai devreme, pe aur: 10 g pentru fiecare secundă rămasă; plata încheie așteptarea', () => {
    const sim = human0();
    sim.nextWaveAt = Infinity;
    const p = sim.players[0];
    for (const b of p.barracks) b.hp = b.maxHp = 1e9;
    p.heroes[0].level = 10;
    p.gold = 10_000;
    expect(sim.heroCost(0, 0)).toBe(HERO.cost); // fără așteptare, prețul obișnuit
    expect(sim.buyHero(0, 1, 0)).toBe(true);
    const kill = () => {
      const h = sim.heroOf(0, 0)!;
      h.hp = 0;
      h.alive = false;
      run(sim, 0.1);
    };
    kill();
    const wait = sim.heroCooldown(0, 0)!;
    expect(wait).toBeGreaterThan(heroRespawnTime(10) - 1);
    const first = sim.heroCost(0, 0)!;
    expect(first).toBe(HERO.cost + HERO.revivePerSecond * Math.ceil(wait));
    expect(heroPrice(heroRespawnTime(10))).toBe(1400);
    // Scade pe măsură ce trece timpul.
    run(sim, 20);
    const price = sim.heroCost(0, 0)!;
    expect(price).toBe(heroPrice(sim.heroCooldown(0, 0)!));
    expect(price).toBeLessThan(first - 18 * HERO.revivePerSecond);
    // Fără destul aur nu merge; cu el, eroul iese imediat și costă exact cât scrie.
    p.gold = price - 1;
    expect(sim.buyHero(0, 1, 0)).toBe(false);
    p.gold = price;
    expect(sim.buyHero(0, 1, 0)).toBe(true);
    expect(p.gold).toBe(0);
    expect(p.stats.goldOnHeroes).toBe(HERO.cost + price);
    expect(sim.heroCooldown(0, 0)).toBe(0);
    // Așteptarea plătită s-a încheiat: dacă moare din nou, începe una nouă, întreagă.
    kill();
    expect(sim.heroCooldown(0, 0)).toBeGreaterThan(heroRespawnTime(10) - 1);
  });

  it('mort și adus înapoi în același pas (de exemplu după Castle Wrath), eroul plătește așteptarea o dată și nu pornește alta', () => {
    for (const how of ['wrath', 'removed'] as const) {
      const sim = human0();
      sim.nextWaveAt = Infinity;
      const p = sim.players[0];
      for (const b of p.barracks) b.hp = b.maxHp = 1e9;
      // Eroul lângă castelul calculatorului din dreapta, cu viața pe care i-o ia Castle Wrath.
      const c = sim.players[1].castle;
      const old = sim.spawnUnit(0, 'hero', c.x, c.y + 120);
      old.hp = MAX_UNIT_HP;
      if (how === 'wrath') {
        sim.players[1].wrathReadyAt = 0;
        expect(sim.castWrath(1)).toBe(true);
      } else old.alive = false; // scos din joc altfel decât printr-o lovitură
      expect(old.alive).toBe(false);
      // Cadavrul e încă în listă până la curățenia de la finalul pasului; eroul se cumpără înainte de ea.
      p.gold = 10_000;
      expect(sim.buyHero(0, 1, 0), how).toBe(true);
      expect(p.gold, how).toBe(10_000 - heroPrice(heroRespawnTime(p.heroes[0].level)));
      run(sim, 0.1);
      expect(sim.heroOf(0, 0), how).toBeDefined();
      expect(sim.heroCooldown(0, 0), how).toBe(0);
    }
  });

  it('calculatorul care nu mai are nimic de cumpărat plătește ca să-și aducă eroul înapoi mai devreme', () => {
    const sim = human0();
    sim.nextWaveAt = Infinity;
    const p = sim.players[1];
    for (const u of UPGRADES) {
      if (u.at === 'castle') p.levels[u.id as keyof CastleLevels] = u.maxLevel;
      else for (const b of p.barracks) b.levels[u.id as BarracksUpgradeId] = u.maxLevel;
    }
    p.heroes[0].readyAt = sim.time + 80; // eroul lui a căzut de curând
    p.gold = 5000;
    run(sim, 2);
    expect(sim.heroOf(1, 0)).toBeDefined();
    expect(p.stats.goldOnHeroes).toBeGreaterThan(HERO.cost);
    expect(sim.heroCooldown(1, 0)).toBe(0);
  });

  it('cât mai are upgrade-uri de cumpărat, calculatorul așteaptă eroul; la un atac mare plătește să-l aducă mai devreme', () => {
    // Fără atac: aurul merge pe upgrade-uri, eroul rămâne mort.
    const calm = human0();
    calm.nextWaveAt = Infinity;
    calm.players[1].heroes[0].readyAt = calm.time + 80;
    calm.players[1].gold = 5000;
    run(calm, 2);
    expect(calm.heroOf(1, 0)).toBeUndefined();
    expect(calm.players[1].stats.goldOnHeroes).toBe(0);
    // Un atac mare la cetate (Castle Wrath încă nu e gata la începutul meciului): eroul iese pe loc, pe aur.
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 21 });
    sim.nextWaveAt = Infinity;
    const p = sim.players[0];
    // Amândoi eroii au căzut de curând (altfel l-ar trimite pe cel gata, cu prețul obișnuit).
    for (const h of p.heroes) h.readyAt = sim.time + 80;
    p.gold = 5000;
    const c = p.castle;
    for (let i = 0; i < 14; i++) sim.spawnUnit(1, 'melee', c.x - 130 + i * 20, c.y + 160);
    run(sim, 1.5);
    expect(sim.heroOf(0, 0) ?? sim.heroOf(0, 1)).toBeDefined();
    expect(p.stats.goldOnHeroes).toBeGreaterThan(HERO.cost);
  });

  it('aura ajută soldații aliați din jurul eroului', () => {
    // Jucătorul uman (nu cumpără nimic singur, deci daunele nu cresc din upgrade-uri).
    const sim = new Simulation({ civs: ['daci', 'romani', 'egipteni', 'vikingi'], humanSlot: 0, seed: 3 });
    const hero = sim.spawnUnit(0, 'hero', MID, MID);
    const near = sim.spawnUnit(0, 'melee', MID + 30, MID);
    const far = sim.spawnUnit(0, 'melee', MID + 400, MID);
    run(sim, SIM_DT);
    expect(hero.stats.name).toBe('Decebalus');
    expect(sim.unitDamage(near)).toBeCloseTo(near.stats.damage * 1.15);
    expect(sim.unitDamage(far)).toBeCloseTo(far.stats.damage);
  });

  it('își folosește singur abilitățile când are inamici în jur', () => {
    const sim = new Simulation({ civs: ['romani', 'daci', 'egipteni', 'vikingi'], humanSlot: -1, seed: 3 });
    const hero = sim.spawnUnit(1, 'hero', MID, MID);
    hero.abilityReadyAt = [0, 0];
    const enemies = Array.from({ length: 5 }, (_, i) => sim.spawnUnit(2, 'melee', MID + 20 + i * 6, MID + 10));
    const hp = enemies.map((u) => u.hp);
    run(sim, 0.5);
    const events = sim.takeEvents().filter((e) => e.type === 'heroAbility');
    expect(events).toContainEqual(expect.objectContaining({ slot: 1, ability: 0 }));
    expect(enemies.some((u, i) => u.hp < hp[i] - 100 || !u.alive)).toBe(true);
  });

  it('eroul lovește clădirile ca un cavalerist', () => {
    expect(HERO.buildingMult).toBe(BUILDING_DAMAGE_BY_CLASS.cavalry);
    for (const civ of CIVS) expect(civ.units.hero.buildingMult).toBe(HERO.buildingMult);
    const sim = human0();
    const t = sim.players[1].towers[0];
    const hero = sim.spawnUnit(0, 'hero', t.x - t.radius - 8, t.y);
    hero.abilityReadyAt = [1e9, 1e9];
    hero.retargetIn = 0;
    let hits = 0;
    let lost = 0;
    for (let i = 0; i < 3 / SIM_DT && hits === 0; i++) {
      const before = t.hp;
      sim.step(SIM_DT);
      if (t.hp < before) {
        hits++;
        lost = before - t.hp;
      }
    }
    expect(hits).toBe(1);
    expect(lost).toBeCloseTo(sim.unitDamage(hero) * HERO.buildingMult * Simulation.armorMultiplier(TOWER.armor), 3);
  });

  it('crește în nivel din ce ucide el: viață, daune, abilități și aură mai puternice', () => {
    const sim = new Simulation({ civs: ['daci', 'romani', 'egipteni', 'vikingi'], humanSlot: 0, seed: 3, formationEvent: 'off' });
    const p = sim.players[0];
    const hero = sim.spawnUnit(0, 'hero', MID, MID);
    hero.abilityReadyAt = [1e9, 1e9];
    const ally = sim.spawnUnit(0, 'melee', MID - 30, MID);
    expect(p.heroes[0].level).toBe(1);
    // Experiență cât aurul victimei, doar pentru lovitura de grație dată de erou.
    const enemy = sim.spawnUnit(1, 'melee', MID + 14, MID);
    enemy.hp = 1;
    hero.retargetIn = 0;
    run(sim, 2);
    expect(enemy.alive).toBe(false);
    expect(p.heroes[0].xp).toBe(enemy.stats.bounty);
    // Încă o victimă, chiar la limita nivelului: eroul trece la nivelul 2.
    p.heroes[0].xp = heroXpToNext(1) - 1;
    const hp = hero.hp;
    const enemy2 = sim.spawnUnit(1, 'melee', MID + 14, MID);
    enemy2.hp = 1;
    hero.retargetIn = 0;
    run(sim, 2);
    expect(enemy2.alive).toBe(false);
    expect(p.heroes[0].level).toBe(2);
    expect(p.heroes[0].xp).toBe(enemy2.stats.bounty - 1);
    expect(sim.takeEvents()).toContainEqual({ type: 'heroLevel', slot: 0, hero: 0, level: 2 });
    expect(hero.maxHp).toBeCloseTo(hero.stats.hp * (1 + HERO_LEVELS.hpPerLevel));
    expect(hero.hp).toBeGreaterThan(hp);
    // Daune: +8% pe nivel; aura (+15% daune) crește cu 10% pe nivel.
    ally.x = hero.x - 20;
    ally.y = hero.y;
    sim.step(SIM_DT);
    const aura = 1 + 0.15 * (1 + HERO_LEVELS.powerPerLevel);
    expect(sim.heroAura(0, 0).damageMult).toBeCloseTo(aura);
    expect(sim.unitDamage(ally)).toBeCloseTo(ally.stats.damage * aura);
    expect(sim.unitDamage(hero)).toBeCloseTo(hero.stats.damage * aura * heroDamageFactor(2));
    // Nu există nivel maxim.
    p.heroes[0].xp = 1e6;
    const enemy3 = sim.spawnUnit(1, 'melee', MID + 14, MID);
    enemy3.hp = 1;
    hero.retargetIn = 0;
    run(sim, 2);
    expect(p.heroes[0].level).toBeGreaterThan(50);
  });

  it('turnurile și castelele dau și ele experiență eroului', () => {
    const sim = human0();
    const p = sim.players[0];
    const t = sim.players[1].towers[0];
    const hero = sim.spawnUnit(0, 'hero', t.x - t.radius - 8, t.y);
    hero.abilityReadyAt = [1e9, 1e9];
    hero.retargetIn = 0;
    t.hp = 1;
    run(sim, 2);
    expect(t.alive).toBe(false);
    // Toată experiența strânsă e exact recompensa turnului.
    expect(p.heroes[0].level).toBeGreaterThan(1);
    expect(totalXp(sim, 0)).toBe(ECONOMY.towerBounty);
  });

  it('primește puțină experiență și când un alt soldat de-ai lui ucide aproape de el, dar nu și departe', () => {
    const sim = human0();
    const hero = idleHero(sim, 0, MID, MID + NEAR);
    idleHero(sim, 1, MID, MID - NEAR); // eroul celuilalt jucător e la fel de aproape
    // Mai puțin decât dacă l-ar fi ucis el, și doar pentru eroul celui care a ucis.
    expect(HERO_LEVELS.allyXpShare).toBeLessThan(0.5);
    expect(armyKill(sim)).toBeCloseTo(sim.players[1].civ.units.melee.bounty * HERO_LEVELS.allyXpShare);
    expect(totalXp(sim, 1)).toBe(0);
    hero.y = MID + FAR;
    expect(armyKill(sim)).toBe(0);
  });

  it('primește aceeași parte din ce ucid turnurile și castelul lui, dacă e aproape', () => {
    for (const type of ['tower', 'castle'] as const) {
      for (const near of [true, false]) {
        const sim = human0();
        const p = sim.players[0];
        // Trage doar clădirea verificată.
        const shooter = type === 'tower' ? p.towers[0] : p.castle;
        for (const b of [p.castle, ...p.towers]) b.cooldown = b === shooter ? 0 : 1e9;
        const enemy = sim.spawnUnit(1, 'melee', shooter.x, shooter.y + shooter.radius + 40);
        enemy.hp = 1;
        idleHero(sim, 0, enemy.x + (near ? NEAR : FAR), enemy.y);
        run(sim, 2);
        expect(enemy.alive, type).toBe(false);
        const expected = near ? enemy.stats.bounty * HERO_LEVELS.allyXpShare : 0;
        expect(totalXp(sim, 0), `${type}, ${near ? 'aproape' : 'departe'}`).toBeCloseTo(expected);
      }
    }
  });

  it('din Castle Wrath primește partea lui doar pentru inamicii din raza lui: soldați, asediu și eroi slăbiți', () => {
    const sim = human0();
    sim.time = CASTLE_WRATH.firstReady;
    const c = sim.players[0].castle;
    const inside = [
      sim.spawnUnit(1, 'melee', c.x, c.y + 180),
      sim.spawnUnit(2, 'siege', c.x, c.y + 200),
      sim.spawnUnit(3, 'hero', c.x, c.y + 200),
    ];
    inside[2].hp = 1;
    // Distanța se măsoară până la marginea victimei: primul soldat e la limită, celălalt cu doi pași mai încolo.
    const outside = sim.spawnUnit(1, 'melee', c.x, inside[0].y - 2);
    sim.spawnUnit(0, 'hero', c.x, inside[0].y + inside[0].radius + HERO_LEVELS.allyXpRange - 1);
    expect(sim.castWrath(0)).toBe(true);
    expect([...inside, outside].some((u) => u.alive)).toBe(false);
    const bounty = inside.reduce((sum, u) => sum + u.stats.bounty, 0);
    expect(totalXp(sim, 0)).toBeCloseTo(bounty * HERO_LEVELS.allyXpShare);
  });

  it('primește aceeași parte din turnurile dărâmate de soldații lui, dacă e aproape', () => {
    for (const near of [true, false]) {
      const sim = human0();
      const t = sim.players[1].towers[0];
      idleHero(sim, 0, t.x - t.radius - (near ? NEAR : FAR), t.y);
      const ally = sim.spawnUnit(0, 'heavy', t.x - t.radius - 8, t.y);
      ally.retargetIn = 0;
      t.hp = 1;
      run(sim, 2);
      expect(t.alive).toBe(false);
      expect(totalXp(sim, 0)).toBeCloseTo(near ? ECONOMY.towerBounty * HERO_LEVELS.allyXpShare : 0);
    }
  });

  it('la clădiri, distanța se măsoară până la marginea lor: castelul dărâmat de soldații lui', () => {
    for (const inside of [true, false]) {
      const sim = human0();
      breach(sim, 1);
      const c = sim.players[1].castle;
      // Pe culoarul spre centru, cu un pas înainte, respectiv după marginea razei.
      idleHero(sim, 0, c.x - c.radius - HERO_LEVELS.allyXpRange + (inside ? 1 : -1), c.y);
      const ally = sim.spawnUnit(0, 'heavy', c.x - c.radius - 8, c.y);
      ally.retargetIn = 0;
      c.hp = 1;
      run(sim, 2);
      expect(c.alive).toBe(false);
      expect(totalXp(sim, 0)).toBeCloseTo(inside ? ECONOMY.castleBounty * HERO_LEVELS.allyXpShare : 0);
    }
  });

  it('ce ucide el însuși rămâne experiență întreagă, chiar dacă lovește mai departe de raza aceea', () => {
    // Ramesses al II-lea: „Rain of Arrows” lovește un grup de inamici aflat mai departe decât allyXpRange.
    const sim = new Simulation({ civs: ['egipteni', 'romani', 'daci', 'vikingi'], humanSlot: 0, seed: 3, formationEvent: 'off' });
    const volley = HEROES.egipteni[0].abilities[0];
    if (volley.type !== 'volley') throw new Error('prima abilitate a lui Ramesses nu mai e o ploaie de săgeți');
    const hero = sim.spawnUnit(0, 'hero', MID, MID);
    hero.abilityReadyAt = [0, 1e9];
    hero.retargetIn = 0;
    const away = (HERO_LEVELS.allyXpRange + volley.range) / 2 + 4;
    const enemies = Array.from({ length: volley.minEnemies }, (_, i) => sim.spawnUnit(1, 'melee', MID, MID + away + i * 2));
    for (const e of enemies) e.hp = 1;
    run(sim, SIM_DT);
    expect(away).toBeGreaterThan(HERO_LEVELS.allyXpRange);
    expect(enemies.some((e) => e.alive)).toBe(false);
    expect(totalXp(sim, 0)).toBe(enemies.reduce((sum, e) => sum + e.stats.bounty, 0));
  });

  it('primește din uciderile armatei doar cât e în viață, pe hartă', () => {
    const sim = human0();
    expect(armyKill(sim)).toBe(0);
    const hero = idleHero(sim, 0, MID, MID + NEAR);
    expect(armyKill(sim)).toBeGreaterThan(0);
    hero.hp = 0;
    hero.alive = false;
    expect(armyKill(sim)).toBe(0);
  });

  it('nivelul rămâne după moarte: eroul cumpărat din nou vine mai puternic, dar se așteaptă mai mult după el', () => {
    const sim = human0();
    const p = sim.players[0];
    p.gold = 5000;
    p.heroes[0].level = 6;
    expect(sim.buyHero(0, 1, 0)).toBe(true);
    const hero = sim.heroOf(0, 0)!;
    expect(hero.maxHp).toBeCloseTo(hero.stats.hp * heroHpFactor(6));
    expect(hero.hp).toBeCloseTo(hero.maxHp);
    hero.hp = 0;
    hero.alive = false;
    run(sim, 0.1);
    expect(p.heroes[0].level).toBe(6);
    expect(heroRespawnTime(6)).toBeGreaterThan(heroRespawnTime(1));
    expect(sim.heroCooldown(0, 0)).toBeGreaterThan(heroRespawnTime(6) - 1);
  });

  it('abilitățile se întăresc cu nivelul, iar reducerea daunelor primite are o limită', () => {
    expect(scaleEffect({ damageMult: 1.3 }, 2).damageMult).toBeCloseTo(1.6);
    expect(scaleEffect({ attackSpeed: 1.5 }, 2).attackSpeed).toBeCloseTo(2);
    expect(scaleEffect({ armor: 2 }, 1.5).armor).toBeCloseTo(3);
    expect(scaleEffect({ damageTaken: 0.5 }, 2).damageTaken).toBeCloseTo(0.25);
    expect(scaleEffect({ damageTaken: 0.5 }, 10).damageTaken).toBe(HERO_LEVELS.minDamageTaken);
    // Nova lui Decebalus: la nivelul 11 (putere ×2) face de două ori mai multe daune.
    const novaDamage = (level: number) => {
      const sim = new Simulation({ civs: ['daci', 'romani', 'egipteni', 'vikingi'], humanSlot: 0, seed: 3, formationEvent: 'off' });
      sim.players[0].heroes[0].level = level;
      const hero = sim.spawnUnit(0, 'hero', MID, MID);
      hero.abilityReadyAt = [0, 1e9];
      hero.cooldown = 1e9;
      hero.retargetIn = 0;
      const enemies = Array.from({ length: 5 }, (_, i) => sim.spawnUnit(1, 'melee', MID + 20 + i * 6, MID + 10));
      for (const e of enemies) {
        e.hp = 1e6;
        e.maxHp = 1e6;
        e.cooldown = 1e9;
      }
      sim.step(SIM_DT);
      return enemies.reduce((s, e) => s + 1e6 - e.hp, 0);
    };
    expect(novaDamage(1)).toBeGreaterThan(0);
    expect(novaDamage(11)).toBeCloseTo(novaDamage(1) * 2, 3);
  });

  it('Castle Wrath nu ucide pe loc un erou, doar îi ia viața celei mai rezistente unități obișnuite', () => {
    const sim = human0();
    sim.time = CASTLE_WRATH.firstReady;
    const c = sim.players[0].castle;
    const hero = sim.spawnUnit(1, 'hero', c.x + 60, c.y + 150);
    expect(sim.castWrath(0)).toBe(true);
    expect(hero.alive).toBe(true);
    expect(hero.hp).toBeCloseTo(hero.maxHp - MAX_UNIT_HP);
  });

  it('Castle Wrath omoară un erou care are cel mult atâta viață; cu puțin mai multă, scapă', () => {
    for (const extra of [0, 1]) {
      const sim = human0();
      sim.time = CASTLE_WRATH.firstReady;
      const c = sim.players[0].castle;
      const hero = sim.spawnUnit(1, 'hero', c.x + 60, c.y + 150);
      hero.hp = MAX_UNIT_HP + extra;
      expect(sim.castWrath(0)).toBe(true);
      expect(hero.alive).toBe(extra > 0);
      if (extra > 0) expect(hero.hp).toBeCloseTo(extra);
    }
  });

  it('evenimentul Castle Wrath spune ai cui eroi au scăpat, ca jurnalul să le poată da numele', () => {
    const sim = human0();
    sim.time = CASTLE_WRATH.firstReady;
    const c = sim.players[0].castle;
    const strong = sim.spawnUnit(1, 'hero', c.x + 60, c.y + 150);
    const weak = sim.spawnUnit(2, 'hero', c.x - 60, c.y + 150);
    weak.hp = MAX_UNIT_HP;
    const soldier = sim.spawnUnit(3, 'melee', c.x, c.y + 150);
    sim.takeEvents();
    expect(sim.castWrath(0)).toBe(true);
    expect([strong.alive, weak.alive, soldier.alive]).toEqual([true, false, false]);
    // Doar eroul care a scăpat; cel slăbit intră la „killed”, ca soldatul.
    expect(sim.takeEvents()).toContainEqual({ type: 'wrath', slot: 0, killed: 2, survivors: [{ slot: 1, hero: 0 }] });
  });

  it('daunele Castle Wrath pentru eroi sunt viața celei mai rezistente unități obișnuite (fără Atlanteans)', () => {
    const hps = PLAYABLE_CIVS.flatMap((civ) => WAVE_KINDS.map((k) => civ.units[k].hp));
    expect(MAX_UNIT_HP).toBe(Math.max(...hps));
    // Orice unitate obișnuită are cel mult atâta viață, deci Wrath ar ucide-o oricum; eroii au mai multă.
    for (const civ of PLAYABLE_CIVS) expect(civ.units.hero.hp).toBeGreaterThan(MAX_UNIT_HP);
  });

  it('calculatorul cumpără eroul în timpul meciului', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 8 });
    run(sim, 240);
    expect(sim.players.some((p) => p.heroes[0].bought > 0)).toBe(true);
    // 4 minute de joc durează aproape 5 secunde (limita implicită a unui test), deci îi dăm mai mult timp.
  }, 60_000);
});

describe('doi eroi pe imperiu', () => {
  it('tipul unității încape în cei 3 biți din stările trimise în multiplayer', () => {
    // encodeSnapshot din protocol.ts: al doilea erou a dus UNIT_KINDS la 7 din cele 8 locuri.
    expect(UNIT_KINDS.length).toBeLessThanOrEqual(8);
  });

  const human0 = (civs: CivId[] = CIVS4) => new Simulation({ civs, humanSlot: 0, seed: 5, formationEvent: 'off' });
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };
  /** Experiența strânsă de eroul `hero` al unui jucător: nivelele trecute plus cea spre nivelul următor. */
  const totalXp = (sim: Simulation, slot: number, hero: 0 | 1) => {
    const h = sim.players[slot].heroes[hero];
    let total = h.xp;
    for (let l = 1; l < h.level; l++) total += heroXpToNext(l);
    return total;
  };
  /** Un erou care stă pe loc și nu atacă singur (retargetIn 0 îl pornește). */
  const still = (sim: Simulation, slot: number, kind: UnitKind, x: number, y: number) => {
    const u = sim.spawnUnit(slot, kind, x, y);
    u.path = [];
    u.retargetIn = 1e9;
    u.abilityReadyAt = [1e9, 1e9];
    return u;
  };

  it('al doilea erou e de alt fel decât primul și e desenat ca o unitate a imperiului', () => {
    for (const civ of PLAYABLE_CIVS) {
      const [first, second] = civ.heroes;
      expect(second.stats.unitClass).not.toBe(first.stats.unitClass);
      expect(first.lookLike).toBeUndefined();
      expect(WAVE_KINDS).toContain(second.lookLike);
      // Modelul simplu (grafica clasică) e același cu al unității al cărei model realist îl folosește.
      expect(civ.units[second.lookLike!].model).toBe(second.stats.model);
    }
    const second = (id: CivId) => CIVS.find((c) => c.id === id)!.heroes[1].stats;
    expect([second('romani').unitClass, second('daci').unitClass, second('egipteni').unitClass, second('vikingi').unitClass]).toEqual([
      'siege',
      'cavalry',
      'priest',
      'archer',
    ]);
    // Cei care trag de departe stau în spate, ca arcașii; Burebista, călare, luptă de aproape, ca primii eroi.
    const sim = human0();
    const kinds = (id: CivId) => CIVS.find((c) => c.id === id)!;
    expect(isRangedUnit({ kind: 'hero2', stats: second('romani') })).toBe(true);
    expect(isRangedUnit({ kind: 'hero2', stats: second('egipteni') })).toBe(true);
    expect(isRangedUnit({ kind: 'hero2', stats: second('vikingi') })).toBe(true);
    expect(isRangedUnit({ kind: 'hero2', stats: second('daci') })).toBe(false);
    for (const civ of PLAYABLE_CIVS) expect(isRangedUnit({ kind: 'hero', stats: kinds(civ.id).units.hero })).toBe(false);
    expect(sim.players[0].heroes).toHaveLength(2);
  });

  it('amândoi eroii pot fi pe hartă deodată, chiar pe același culoar, fiecare cu prețul și așteptarea lui', () => {
    const sim = human0();
    const p = sim.players[0];
    for (const b of p.barracks) b.hp = b.maxHp = 1e9;
    p.gold = 2000;
    expect(sim.buyHero(0, 2, 0)).toBe(true);
    // Primul e pe hartă; al doilea se cumpără în continuare cu prețul obișnuit.
    expect(sim.heroCost(0, 0)).toBeNull();
    expect(sim.heroCost(0, 1)).toBe(HERO.cost);
    expect(sim.buyHero(0, 2, 1)).toBe(true);
    expect(p.gold).toBe(2000 - 2 * HERO.cost);
    const first = sim.heroOf(0, 0)!;
    const second = sim.heroOf(0, 1)!;
    expect(second).not.toBe(first);
    expect([first.kind, second.kind]).toEqual(['hero', 'hero2']);
    expect(second.stats.name).toBe('Vitruvius');
    expect([first.targetBase, second.targetBase]).toEqual([2, 2]);
    expect(sim.takeEvents()).toEqual(
      expect.arrayContaining([
        { type: 'hero', slot: 0, hero: 0, lane: 2 },
        { type: 'hero', slot: 0, hero: 1, lane: 2 },
      ]),
    );
    // Nu se cumpără de două ori același erou și nu există un al treilea.
    expect(sim.buyHero(0, 1, 1)).toBe(false);
    expect(sim.buyHero(0, 1, 2 as 0)).toBe(false);
    expect(sim.buyHero(0, 1, -1 as 0)).toBe(false);
    // Moare doar al doilea: doar el așteaptă și doar el costă mai mult până atunci.
    second.hp = 0;
    second.alive = false;
    run(sim, 0.1);
    const wait = sim.heroCooldown(0, 1)!;
    expect(wait).toBeGreaterThan(heroRespawnTime(1) - 1);
    expect(sim.heroCooldown(0, 0)).toBe(0);
    expect(sim.heroOf(0, 0)).toBe(first);
    expect(sim.heroCost(0, 1)).toBe(heroPrice(wait));
    p.gold = 5000;
    expect(sim.buyHero(0, 1, 1)).toBe(true);
    expect(sim.heroCooldown(0, 1)).toBe(0);
    expect(p.heroes.map((h) => h.bought)).toEqual([1, 2]);
  });

  it('fiecare erou are nivelul și experiența lui; celălalt, aproape, primește doar o parte, ca de la armată', () => {
    const sim = human0();
    const enemy = still(sim, 1, 'melee', MID + 100, MID);
    enemy.hp = 1;
    // Vitruvius trage de departe; Caesar stă aproape de inamic, dar nu lovește.
    const caesar = still(sim, 0, 'hero', MID + 100, MID + HERO_LEVELS.allyXpRange / 2);
    const vitruvius = still(sim, 0, 'hero2', MID - 100, MID);
    vitruvius.retargetIn = 0;
    for (let i = 0; i < 6 / SIM_DT && enemy.alive; i++) sim.step(SIM_DT);
    expect(enemy.alive).toBe(false);
    expect(caesar.alive).toBe(true);
    const own = totalXp(sim, 0, 1);
    expect(own).toBeGreaterThan(0);
    expect(totalXp(sim, 0, 0)).toBeCloseTo(own * HERO_LEVELS.allyXpShare);
    // Nivelul unuia nu-l schimbă pe al celuilalt, nici viața lui.
    sim.debugHeroLevel(0, 1);
    sim.debugHeroLevel(0, 1);
    expect(sim.players[0].heroes.map((h) => h.level)).toEqual([1, 3]);
    expect(vitruvius.maxHp).toBeCloseTo(vitruvius.stats.hp * heroHpFactor(3));
    expect(caesar.maxHp).toBeCloseTo(caesar.stats.hp);
    expect(sim.unitDamage(vitruvius)).toBeGreaterThan(vitruvius.stats.damage * heroDamageFactor(2));
  });

  it('eroii care trag de departe lovesc cu proiectile și nu se apropie de țintă', () => {
    const sim = human0(['vikingi', 'romani', 'daci', 'egipteni']);
    const ivar = still(sim, 0, 'hero2', MID, MID);
    ivar.retargetIn = 0;
    const enemy = still(sim, 1, 'heavy', MID + 120, MID);
    enemy.buffs.push({ damageTaken: 0, until: 1e9 });
    let shot = false;
    for (let i = 0; i < 3 / SIM_DT; i++) {
      sim.step(SIM_DT);
      shot ||= sim.projectiles.some((pr) => pr.hero === ivar);
    }
    expect(ivar.stats.name).toBe('Ivar the Boneless');
    expect(shot).toBe(true);
    expect(Math.hypot(enemy.x - ivar.x, enemy.y - ivar.y)).toBeGreaterThan(60);
  });

  it('Vitruvius lovește clădirile ca o mașină de asediu și le țintește întâi', () => {
    for (const civ of PLAYABLE_CIVS) {
      const expected = civ.heroes[1].stats.unitClass === 'siege' ? 5 : HERO.buildingMult;
      expect(civ.units.hero2.buildingMult).toBe(expected);
    }
    const sim = human0();
    const towers = sim.players[1].towers;
    const t = towers[0];
    // Lângă el stă și un soldat inamic, mult mai aproape decât turnurile: o mașină de asediu trage totuși într-un turn.
    const v = still(sim, 0, 'hero2', t.x - t.radius - 150, t.y);
    still(sim, 1, 'melee', v.x + 40, v.y);
    v.retargetIn = 0;
    const hp = () => towers.reduce((s, b) => s + b.hp, 0);
    const before = hp();
    run(sim, 6);
    expect(v.target?.isBuilding).toBe(true);
    expect(hp()).toBeLessThan(before - 300);
  });

  it('Field Repairs repară clădirile lui din jur, dar nu o baracă dărâmată și nici pe cele departe', () => {
    const sim = human0();
    const p = sim.players[0];
    const repair = HEROES.romani[1].abilities[1];
    if (repair.type !== 'repair') throw new Error('a doua abilitate a lui Vitruvius nu mai e repararea');
    const [near, far] = p.barracks;
    const v = still(sim, 0, 'hero2', near.x, near.y + near.radius + 20);
    for (const b of [near, far]) b.hp = b.maxHp / 2;
    // Abilitățile se verifică odată cu căutarea unei ținte.
    v.abilityReadyAt = [1e9, 0];
    v.retargetIn = 0;
    run(sim, SIM_DT * 2);
    expect(near.hp).toBeCloseTo(near.maxHp * (0.5 + repair.fraction));
    expect(far.hp).toBe(far.maxHp / 2);
    expect(sim.takeEvents()).toContainEqual(expect.objectContaining({ type: 'heroAbility', slot: 0, hero: 1, ability: 1 }));
    // O baracă dărâmată se reclădește, nu se repară.
    near.hp = 0;
    near.alive = false;
    v.abilityReadyAt = [1e9, 0];
    v.retargetIn = 0;
    run(sim, SIM_DT * 2);
    expect(near.hp).toBe(0);
  });

  it('lângă amândoi eroii, un soldat primește ambele aure', () => {
    // Decebal: +15% daune; Burebista: +10% daune și +1 armură.
    const sim = human0(['daci', 'romani', 'egipteni', 'vikingi']);
    still(sim, 0, 'hero', MID, MID);
    still(sim, 0, 'hero2', MID + 30, MID);
    const both = still(sim, 0, 'melee', MID + 15, MID);
    const one = still(sim, 0, 'melee', MID - 90, MID);
    run(sim, SIM_DT);
    expect(sim.unitDamage(both)).toBeCloseTo(both.stats.damage * 1.15 * 1.1);
    expect(sim.unitDamage(one)).toBeCloseTo(one.stats.damage * 1.15);
  });

  it('Castle Wrath spune și care dintre cei doi eroi a scăpat', () => {
    const sim = human0();
    const c = sim.players[0].castle;
    const second = still(sim, 1, 'hero2', c.x, c.y + 120);
    second.hp = second.maxHp = MAX_UNIT_HP * 3;
    expect(sim.castWrath(0)).toBe(false); // nu e gata la începutul meciului
    sim.players[0].wrathReadyAt = 0;
    expect(sim.castWrath(0)).toBe(true);
    expect(sim.takeEvents()).toContainEqual(expect.objectContaining({ type: 'wrath', slot: 0, survivors: [{ slot: 1, hero: 1 }] }));
  });

  it('calculatorul își cumpără amândoi eroii în timpul meciului', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 8 });
    run(sim, 360);
    expect(sim.players.some((p) => p.heroes.every((h) => h.bought > 0))).toBe(true);
  }, 90_000);
});

describe('Victory Monument (cel prea bun valorează mai mult)', () => {
  /** Jucătorul 1 e om (nu-și cheltuie aurul), jucătorul 0 e cel care o ia înainte. */
  const newSim = () => new Simulation({ civs: CIVS4, humanSlot: 1, seed: 5, formationEvent: 'off' });
  /** Aurul câștigat: jucătorul 0 are `leader`, ceilalți `others`, apoi pas până la următoarea verificare. */
  const check = (sim: Simulation, leader: number, others: number) => {
    sim.players.forEach((p) => (p.stats.goldEarned = p.slot === 0 ? leader : others));
    const s = sim as unknown as { nextMonumentCheck: number };
    sim.time = Math.max(sim.time, s.nextMonumentCheck - SIM_DT / 2);
    sim.step(SIM_DT);
    return sim.players.map((p) => p.monument);
  };

  it('nu apare la începutul meciului, chiar dacă cineva e mult înainte', () => {
    const sim = newSim();
    sim.players[0].stats.goldEarned = 5000;
    for (let i = 0; i < 30; i++) sim.step(SIM_DT);
    expect(sim.players[0].monument).toBe(0);
  });

  it('crește cu avansul față de al doilea imperiu și cade doar când ceilalți îl ajung clar', () => {
    const sim = newSim();
    expect(check(sim, 2600, 2400)).toEqual([0, 0, 0, 0]); // avans prea mic
    expect(check(sim, 3300, 2400)).toEqual([1, 0, 0, 0]); // 1,37× și 900 în plus
    expect(sim.takeEvents()).toContainEqual({ type: 'monument', slot: 0, level: 1 });
    expect(sim.bountyMult(0)).toBeCloseTo(1 + MONUMENT.bountyPerLevel);
    expect(sim.bountyMult(1)).toBe(1);
    expect(check(sim, 4000, 2400)).toEqual([2, 0, 0, 0]); // 1,67×
    expect(check(sim, 5000, 2400)).toEqual([3, 0, 0, 0]); // 2,08×
    // Puțin sub prag (1,96× < 2×, dar peste 2× - 0,1): rămâne.
    expect(check(sim, 4700, 2400)).toEqual([3, 0, 0, 0]);
    // Ceilalți se apropie (1,77×): coboară la nivelul 2.
    expect(check(sim, 4700, 2650)).toEqual([2, 0, 0, 0]);
    // L-au ajuns: monumentul cade.
    expect(check(sim, 4700, 4500)).toEqual([0, 0, 0, 0]);
    expect(sim.takeEvents()).toContainEqual({ type: 'monument', slot: 0, level: 0 });
    // Un imperiu eliminat nu are monument.
    check(sim, 9000, 3000);
    expect(sim.players[0].monument).toBe(3);
    const castle = sim.players[0].castle;
    castle.hp = 0;
    castle.alive = false;
    (sim as unknown as { destroyCastle(slot: number, by: number): void }).destroyCastle(0, 2);
    expect(check(sim, 9000, 3000)).toEqual([0, 0, 0, 0]);
  });

  it('unitățile celui cu monument aduc mai mult aur celui care le ucide (și prin Castle Wrath)', () => {
    const sim = newSim();
    check(sim, 4000, 2400);
    expect(sim.players[0].monument).toBe(2);
    const p1 = sim.players[1];
    const victim = sim.spawnUnit(0, 'melee', MID, MID);
    victim.hp = 1;
    victim.cooldown = 1e9;
    const killer = sim.spawnUnit(1, 'melee', MID + 12, MID);
    killer.retargetIn = 0;
    const gold = p1.gold;
    const t0 = sim.time;
    for (let i = 0; i < 2 / SIM_DT && victim.alive; i++) sim.step(SIM_DT);
    expect(victim.alive).toBe(false);
    const fromKill = p1.gold - gold - sim.income(1) * (sim.time - t0);
    expect(fromKill).toBeCloseTo(victim.stats.bounty * (1 + 2 * MONUMENT.bountyPerLevel), 3);
    // Castle Wrath: aceeași recompensă mărită.
    sim.time = Math.max(sim.time, CASTLE_WRATH.firstReady);
    const c = sim.players[1].castle;
    const near = sim.spawnUnit(0, 'melee', c.x, c.y + 150);
    const before = p1.gold;
    expect(sim.castWrath(1)).toBe(true);
    expect(near.alive).toBe(false);
    expect(p1.gold - before).toBeCloseTo(sim.unitBounty(near) * 1, 3);
    expect(sim.unitBounty(near)).toBeCloseTo(near.stats.bounty * 2);
  });
});

describe('statisticile meciului', () => {
  // Un singur meci întreg, folosit de ambele teste (durează câteva secunde).
  let played: Simulation | null = null;
  const match = () => (played ??= runToEnd(CIVS4, 7));

  it('se adună corect pe parcursul unui meci întreg', () => {
    const sim = match();
    expect(sim.isOver).toBe(true);
    // Cine a ales aurul la evenimentul formațiilor l-a primit pe lângă ce a câștigat (nu se numără la „Gold earned”).
    const events = sim.takeEvents();
    const offered = events.find((e) => e.type === 'formationChoice')?.gold ?? 0;
    const chosen = events.findIndex((e) => e.type === 'formationsChosen');
    const picks = events.find((e) => e.type === 'formationsChosen')?.picks;
    // Cine căzuse deja apare la alegeri cu „gold”, dar nu mai primește nimic.
    const fallen = events.slice(0, Math.max(0, chosen)).flatMap((e) => (e.type === 'castleDestroyed' ? [e.slot] : []));
    for (const p of sim.players) {
      const st = p.stats;
      const trained = Object.values(st.unitsTrained).reduce((a, b) => a + b, 0);
      expect(trained).toBeGreaterThan(0);
      expect(p.unitsLost).toBeLessThanOrEqual(trained);
      // Aurul de acum = aurul de start + ce a câștigat (și cufărul ales) - ce a cheltuit.
      const chest = picks?.[p.slot] === 'gold' && !fallen.includes(p.slot) ? offered : 0;
      expect(p.gold).toBeCloseTo(ECONOMY.startGold + st.goldEarned + chest - st.goldOnUpgrades - st.goldOnHeroes, 3);
      expect(st.peakArmy).toBeGreaterThan(0);
    }
    // Fiecare unitate pierdută a fost ucisă de cineva; fiecare castel distrus, la fel.
    const sum = (f: (p: (typeof sim.players)[number]) => number) => sim.players.reduce((s, p) => s + f(p), 0);
    expect(sum((p) => p.kills)).toBe(sum((p) => p.unitsLost));
    expect(sum((p) => p.stats.castlesDestroyed)).toBe(3);
    expect(sim.players[sim.winner!].stats.damageToBuildings).toBeGreaterThan(0);
  }, 120_000);

  it('istoricul are o fotografie la câteva secunde și una la fiecare castel distrus', () => {
    const sim = match();
    const h = sim.history;
    expect(h[0].time).toBe(0);
    for (let i = 1; i < h.length; i++) expect(h[i].time).toBeGreaterThanOrEqual(h[i - 1].time);
    expect(h[h.length - 1].time).toBeCloseTo(sim.time, 5);
    // Ultima fotografie: câștigătorul are încă apărarea, ceilalți au zero.
    const last = h[h.length - 1];
    for (const p of sim.players) {
      if (p.slot === sim.winner) expect(last.players[p.slot].defenses).toBeGreaterThan(0);
      else expect(last.players[p.slot].defenses).toBe(0);
      // Fiecare jucător eliminat are o fotografie exact în momentul eliminării.
      if (p.eliminatedAt !== null) expect(h.some((s) => s.time === p.eliminatedAt && s.players[p.slot].defenses === 0)).toBe(true);
    }
    expect(h.length).toBeGreaterThan(sim.time / 5);
  }, 120_000);
});

describe('aceeași civilizație la mai mulți jucători', () => {
  it('dublurile primesc nume și culori diferite', () => {
    const looks = playerLooks(['romani', 'romani', 'daci', 'romani']);
    expect(looks.map((l) => l.name)).toEqual(['Romans', 'Romans II', 'Dacians', 'Romans III']);
    expect(new Set(looks.map((l) => l.css)).size).toBe(4);
    expect(looks[0].css).toBe(PLAYABLE_CIVS.find((c) => c.id === 'romani')!.css);
    const sim = new Simulation({ civs: ['romani', 'romani', 'daci', 'vikingi'], humanSlot: 0, seed: 3 });
    expect(sim.players[1].name).toBe('Romans II');
  });
});

describe('evenimentul formațiilor de luptă', () => {
  const HUMAN = 3;
  // Romanii în stânga (3): Equites (cavalerie) sunt mult mai rapizi decât legionarii.
  const CIVS_R: CivId[] = ['vikingi', 'daci', 'egipteni', 'romani'];
  const run = (sim: Simulation, seconds: number) => {
    for (let i = 0; i < seconds / SIM_DT; i++) sim.step(SIM_DT);
  };
  /** Un meci în care evenimentul apare sigur la valul 1, iar calculatoarele au personalități cunoscute. */
  const eventSim = (formationEvent: 'random' | 'off' | number = 1) =>
    new Simulation({
      civs: CIVS_R,
      humanSlot: HUMAN,
      seed: 21,
      formationEvent,
      personalities: ['aggressive', 'defensive', 'economic', 'balanced'],
    });
  /** Până la eveniment (înaintea valului 1). */
  const runToChoice = (sim: Simulation) => {
    for (let i = 0; i < 5000 && !sim.formationChoice; i++) sim.step(SIM_DT);
    expect(sim.formationChoice).not.toBeNull();
  };
  /** Un val al jucătorului uman, cu formația dată (sau fără), cu unități grele. */
  const humanWave = (pick: FormationPick | null) => {
    const sim = eventSim(pick ? 1 : 'off');
    sim.players[HUMAN].gold = 10_000;
    buyAtEachBarracks(sim, HUMAN, 'tier');
    if (pick) {
      runToChoice(sim);
      sim.chooseFormation(HUMAN, pick);
    } else {
      while (sim.wave < 2) sim.step(SIM_DT);
    }
    const before = new Set(sim.units.map((u) => u.id));
    while (sim.wave < 2) sim.step(SIM_DT);
    return { sim, mine: sim.units.filter((u) => u.owner === HUMAN && !before.has(u.id)) };
  };

  it('apare în aproximativ 80% din meciuri, devreme (valurile 3-6) sau târziu (12-18)', () => {
    const waves = Array.from({ length: 400 }, (_, i) => new Simulation({ civs: CIVS4, humanSlot: -1, seed: i }).formationWave);
    const happened = waves.filter((w): w is number => w !== null);
    expect(happened.length).toBeGreaterThan(280);
    expect(happened.length).toBeLessThan(360);
    for (const w of happened) expect((w >= 3 && w <= 6) || (w >= 12 && w <= 18)).toBe(true);
    expect(happened.some((w) => w <= 6)).toBe(true);
    expect(happened.some((w) => w >= 12)).toBe(true);
    expect(new Simulation({ civs: CIVS4, humanSlot: -1, seed: 1, formationEvent: 'off' }).formationWave).toBeNull();
  });

  it('jocul stă pe loc până alege și omul; calculatoarele aleg pe loc, după personalitate', () => {
    const sim = eventSim();
    runToChoice(sim);
    const c = sim.formationChoice!;
    expect(c.wave).toBe(1);
    expect(c.gold).toBe(formationGold(1));
    expect(c.picks).toEqual(['wedge', 'shieldWall', 'gold', null]);
    const time = sim.time;
    const positions = sim.units.map((u) => [u.x, u.y]);
    run(sim, 5);
    expect(sim.time).toBe(time);
    expect(sim.units.map((u) => [u.x, u.y])).toEqual(positions);
    // Nu se poate alege ceva ce nu există, nici de două ori.
    expect(sim.chooseFormation(HUMAN, 'phalanx' as FormationPick)).toBe(false);
    const gold = sim.players[2].gold;
    expect(sim.chooseFormation(HUMAN, 'line')).toBe(true);
    expect(sim.chooseFormation(HUMAN, 'wedge')).toBe(false);
    expect(sim.formationChoice).toBeNull();
    expect(sim.players.map((p) => p.formation)).toEqual(['wedge', 'shieldWall', null, 'line']);
    expect(sim.players[2].gold).toBe(gold + formationGold(1));
    run(sim, 1);
    expect(sim.time).toBeGreaterThan(time);
  });

  it('la un eveniment târziu, calculatorul economic ia o formație: aurul îl ajută doar cât mai are ce cumpăra cu el', () => {
    const picksAt = (wave: number) => {
      const sim = eventSim(wave);
      sim.wave = wave;
      runToChoice(sim);
      return sim.formationChoice!.picks;
    };
    expect(picksAt(FORMATION_EVENT.earlyWaves[1])).toEqual(['wedge', 'shieldWall', 'gold', null]);
    expect(picksAt(FORMATION_EVENT.lateWaves[0])).toEqual(['wedge', 'shieldWall', 'line', null]);
  });

  it('aurul crește cu valul la care apare evenimentul', () => {
    expect(formationGold(12)).toBeGreaterThan(formationGold(3));
  });

  it('aurul ajunge măcar pentru primele trei niveluri de arme și de armură: atât cântărește o formație', () => {
    const three = (id: 'attack' | 'armor') => [0, 1, 2].reduce((sum, level) => sum + UPGRADE_BY_ID[id].cost(level), 0);
    expect(formationGold(FORMATION_EVENT.earlyWaves[0])).toBeGreaterThanOrEqual(three('attack') + three('armor'));
  });

  it('aurul luat în locul formației nu se pune la aurul câștigat, deci nu ridică un Victory Monument', () => {
    const sim = eventSim();
    runToChoice(sim);
    const { stats } = sim.players[HUMAN];
    const earned = stats.goldEarned;
    const gold = sim.players[HUMAN].gold;
    expect(sim.chooseFormation(HUMAN, 'gold')).toBe(true);
    expect(sim.players[HUMAN].gold).toBe(gold + formationGold(1));
    expect(stats.goldEarned).toBe(earned);
  });

  it('dacă omul iese din joc în timp ce se alege, calculatorul alege în locul lui', () => {
    const sim = eventSim();
    runToChoice(sim);
    sim.setHuman(HUMAN, false);
    expect(sim.formationChoice).toBeNull();
    expect(sim.players[HUMAN].formation).toBe('line');
  });

  it('când trece timpul (în multiplayer), calculatorul alege doar pentru cine n-a ales', () => {
    const sim = new Simulation({
      civs: CIVS_R,
      humanSlot: -1,
      humanSlots: [0, HUMAN],
      seed: 21,
      formationEvent: 1,
      personalities: ['aggressive', 'defensive', 'economic', 'balanced'],
    });
    runToChoice(sim);
    expect(sim.chooseFormation(0, 'gold')).toBe(true);
    expect(sim.formationChoice).not.toBeNull();
    sim.finishFormationChoice();
    expect(sim.formationChoice).toBeNull();
    expect(sim.players.map((p) => p.formation)).toEqual([null, 'shieldWall', null, 'line']);
    // Omul rămâne om: calculatorul a ales doar formația.
    expect(sim.players[HUMAN].isHuman).toBe(true);
    // Fără eveniment, nu face nimic.
    sim.finishFormationChoice();
    expect(sim.players[HUMAN].formation).toBe('line');
  });

  it('cu aurul ales (sau fără eveniment), fiecare unitate merge cu viteza ei', () => {
    const { sim, mine } = humanWave('gold');
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((u) => u.formation === null)).toBe(true);
    expect(sim.formations.filter((f) => f.owner === HUMAN)).toHaveLength(0);
    const heavy = mine.find((u) => u.kind === 'heavy')!;
    const start = { x: heavy.x, y: heavy.y };
    run(sim, 2);
    expect(Math.hypot(heavy.x - start.x, heavy.y - start.y)).toBeGreaterThan(heavy.stats.speed * 1.5);
  });

  it('cu o formație, fiecare culoar pleacă în formație: pedestrașii în față, arcașii în spate', () => {
    for (const pick of FORMATION_IDS) {
      const { sim, mine } = humanWave(pick);
      const forms = sim.formations.filter((f) => f.owner === HUMAN);
      expect(forms).toHaveLength(3);
      expect(mine.every((u) => u.formation !== null)).toBe(true);
      for (const f of forms) {
        expect(f.type).toBe(pick);
        const back = (k: string) => f.members.filter((m) => m.kind === k).map((m) => m.rank.back);
        // La zidul de scuturi, arcașii sunt la mijloc: o parte din pedestrași merge în spatele lor.
        expect(Math.min(...back('melee'))).toBeLessThan(Math.min(...back('ranged')));
        if (pick !== 'shieldWall') expect(Math.max(...back('melee'))).toBeLessThan(Math.min(...back('ranged')));
        // Zidul de scuturi: niciun pedestraș în spatele arcașilor.
        else expect(Math.max(...back('melee'))).toBeLessThanOrEqual(Math.max(...back('ranged')));
      }
    }
  });

  it('zidul de scuturi e un U: pedestrași în față și pe laturi, arcașii înăuntru', () => {
    const kinds: UnitKind[] = ['heavy', 'melee', 'melee', 'melee', 'melee', 'melee', 'melee', 'ranged', 'ranged', 'ranged', 'ranged'];
    const ranks = formationRanks('shieldWall', kinds);
    const melee = ranks.filter((_r, i) => kinds[i] !== 'ranged');
    const archers = ranks.filter((_r, i) => kinds[i] === 'ranged');
    // Rândul din față: numai pedestrași, 4.
    expect(ranks.filter((r) => r.back === 0)).toHaveLength(4);
    expect(archers.every((a) => a.back > 0)).toBe(true);
    // Laturile: pedestrașii de după primul rând stau la margini, arcașii între ei.
    const edge = Math.max(...melee.map((m) => Math.abs(m.side)));
    for (const m of melee.filter((m) => m.back > 0)) expect(Math.abs(m.side)).toBe(edge);
    for (const a of archers) expect(Math.abs(a.side)).toBeLessThan(edge);
    expect(Math.max(...melee.map((m) => m.back))).toBeLessThanOrEqual(Math.max(...archers.map((a) => a.back)));
  });

  it('pana are un singur soldat în vârf; linia de bătaie are rânduri de câte trei', () => {
    const kinds: UnitKind[] = ['heavy', 'melee', 'melee', 'melee', 'melee', 'melee', 'melee', 'melee', 'ranged', 'ranged'];
    const front = (id: FormationId) => formationRanks(id, kinds).filter((r) => r.back === 0).length;
    expect(front('wedge')).toBe(1);
    expect(front('line')).toBe(3);
    expect(front('shieldWall')).toBe(4);
  });

  it('linia de bătaie merge cu pasul celui mai lent soldat, iar cavaleria nu fuge înainte', () => {
    const { sim } = humanWave('line');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    const slowest = Math.min(...f.members.map((m) => m.stats.speed));
    const heavy = f.members.find((m) => m.kind === 'heavy')!;
    const start = { x: f.x, y: f.y };
    const heavyStart = { x: heavy.x, y: heavy.y };
    run(sim, 2);
    expect(Math.hypot(f.x - start.x, f.y - start.y)).toBeLessThanOrEqual(slowest * 2 + 1);
    expect(Math.hypot(heavy.x - heavyStart.x, heavy.y - heavyStart.y)).toBeLessThanOrEqual(slowest * 2 + 15);
  });

  it('formațiile dau bonusuri: zidul de scuturi armură, pana șarjă la începutul luptei', () => {
    const shield = humanWave('shieldWall');
    const su = shield.mine.find((u) => u.kind === 'melee')!;
    const plain = humanWave('gold').mine.find((u) => u.kind === 'melee')!;
    expect(shield.sim.armorOf(su)).toBe(plain.stats.armor + 3);

    const { sim } = humanWave('wedge');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    const u = f.members.find((m) => m.kind === 'melee')!;
    const calm = sim.unitDamage(u);
    const enemy = sim.spawnUnit(0, 'melee', f.x, f.y);
    enemy.hp = 1e9;
    run(sim, 1);
    expect(f.fighting).toBe(true);
    expect(sim.unitDamage(u)).toBeCloseTo(calm * 1.2, 5);
    run(sim, FORMATIONS.wedge.chargeSeconds! + 0.5);
    expect(sim.unitDamage(u)).toBeCloseTo(calm, 5);
  });

  it('când cineva din formație luptă, formația se oprește', () => {
    const { sim } = humanWave('line');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    const enemy = sim.spawnUnit(0, 'melee', f.x, f.y);
    enemy.hp = 1e9;
    run(sim, 1);
    expect(f.members.some((m) => m.target === enemy)).toBe(true);
    const pos = { x: f.x, y: f.y };
    run(sim, 1);
    expect(Math.hypot(f.x - pos.x, f.y - pos.y)).toBeLessThan(0.01);
  });

  it('când formația dă de inamici, toți soldații ei atacă, apoi formația se reface și pleacă mai departe', () => {
    const { sim } = humanWave('line');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    run(sim, 1);
    // Un inamic în fața formației, care nu moare deocamdată.
    const ahead = { x: f.x + Math.cos(f.heading) * 30, y: f.y + Math.sin(f.heading) * 30 };
    const enemy = sim.spawnUnit(0, 'melee', ahead.x, ahead.y);
    enemy.hp = 1e9;
    run(sim, 2);
    const fighters = f.members.filter((m) => m.kind !== 'siege');
    expect(fighters.length).toBeGreaterThan(3);
    expect(fighters.every((m) => m.target === enemy)).toBe(true);
    // Inamicul moare: formația se reface (fiecare la locul lui) și merge mai departe, până dă de valul de pe culoar.
    enemy.hp = 0;
    enemy.alive = false;
    run(sim, 3);
    expect(f.alive).toBe(true);
    expect(f.fighting).toBe(false);
    const pos = { x: f.x, y: f.y };
    run(sim, 1);
    expect(Math.hypot(f.x - pos.x, f.y - pos.y)).toBeGreaterThan(10);
  });

  /** Formația omului de pe culoarul spre `lane`, singură pe hartă, cu soldații la locurile lor, după `along` pași de la castel. */
  const aloneOnLane = (pick: FormationId, lane: number, along: number) => {
    const { sim } = humanWave(pick);
    // Fără alte valuri și fără calculatoare, care ar trimite întăriri și eroi.
    sim.nextWaveAt = Infinity;
    for (const slot of [0, 1, 2]) sim.setHuman(slot, true);
    const f = sim.formations.find((x) => x.owner === HUMAN && x.targetBase === lane)!;
    for (const u of sim.units) if (!f.members.includes(u)) u.alive = false;
    const c = sim.players[HUMAN].castle;
    const [dx, dy] = [Math.cos(f.heading), Math.sin(f.heading)].map(Math.round);
    [f.x, f.y] = [c.x + dx * along, c.y + dy * along];
    for (const m of f.members) [m.x, m.y] = [f.x - dx * m.rank.back - dy * m.rank.side, f.y - dy * m.rank.back + dx * m.rank.side];
    return { sim, f };
  };
  /** Un inamic care stă pe loc, nu lovește și nu moare până nu e scos din joc. */
  const dummy = (sim: Simulation, x: number, y: number) => {
    const enemy = sim.spawnUnit(0, 'melee', x, y);
    enemy.hp = 1e9;
    enemy.stats = { ...enemy.stats, speed: 0, damage: 0 };
    return enemy;
  };
  /** Cel mai lung drum înapoi făcut de vreun soldat în timpul dat; `along` = cât de departe pe drum e cineva. */
  const steppedBack = (sim: Simulation, soldiers: Simulation['units'], seconds: number, along: (u: Vec) => number) => {
    const farthest = soldiers.map(along);
    let worst = 0;
    for (let i = 0; i < seconds / SIM_DT; i++) {
      sim.step(SIM_DT);
      soldiers.forEach((u, k) => {
        farthest[k] = Math.max(farthest[k], along(u));
        worst = Math.max(worst, farthest[k] - along(u));
      });
    }
    return worst;
  };

  it('după luptă, nimeni nu dă înapoi: primii soldați îi așteaptă pe ceilalți, apoi pleacă toți mai departe', () => {
    for (const pick of FORMATION_IDS) {
      const { sim, f } = aloneOnLane(pick, 1, 320);
      const soldiers = f.members.filter((m) => m.kind !== 'siege');
      // Lupta îi duce pe pedestrași în față și strică rândurile.
      const first = dummy(sim, f.x + 140, f.y);
      run(sim, 5);
      expect(f.fighting, pick).toBe(true);
      expect(Math.max(...soldiers.map((m) => m.x)), pick).toBeGreaterThan(f.x + 80);
      first.alive = false;
      expect(steppedBack(sim, soldiers, 2, (u) => u.x), pick).toBeLessThan(4);
      // Alt inamic în față: cei care așteaptă intră în luptă, fără să se fi întors.
      const second = dummy(sim, Math.max(...soldiers.map((m) => m.x)) + 100, f.y);
      run(sim, 3);
      expect(f.fighting, pick).toBe(true);
      second.alive = false;
      const from = f.x;
      expect(steppedBack(sim, soldiers, 7, (u) => u.x), pick).toBeLessThan(4);
      expect(f.x - from, pick).toBeGreaterThan(60);
      expect(f.members.filter((m) => m.kind !== 'siege'), pick).toHaveLength(soldiers.length);
      // Rândurile sunt iar la locul lor (în mers, formația rabdă 25 de pași până să-i aștepte pe cei mai lenți).
      for (const m of soldiers) expect(Math.hypot(f.x - m.rank.back - m.x, f.y + m.rank.side - m.y), pick).toBeLessThan(26);
    }
  });

  it('după o luptă dusă dincolo de colț, soldații nu se mai întorc la colț', () => {
    const { sim, f } = aloneOnLane('line', 0, 560);
    // Culoarul urcă până la colțul din stânga-sus (M, M), apoi merge la dreapta, spre castelul de sus.
    const along = (u: Vec) => (u.x - M > u.y - M ? u.x - M : M - u.y);
    const soldiers = f.members.filter((m) => m.kind !== 'siege');
    const enemy = dummy(sim, M + 230, M);
    // Un tovarăș dă primul de inamic; ceilalți vin pe după colț.
    [soldiers[0].x, soldiers[0].y] = [M + 150, M];
    run(sim, 8);
    expect(f.fighting).toBe(true);
    const around = soldiers.filter((m) => m.x > M + 60);
    expect(around.length).toBeGreaterThan(2);
    enemy.alive = false;
    expect(steppedBack(sim, around, 6, along)).toBeLessThan(4);
    expect(f.x).toBeGreaterThan(M + 150);
    expect(soldiers.every((m) => m.formation === f)).toBe(true);
  });

  it('un soldat rămas departe de formație luptă cu inamicul de lângă el, nu fuge de el la locul lui', () => {
    for (const kind of ['melee', 'ranged'] as const) {
      const { sim, f } = aloneOnLane('line', 1, 600);
      while (f.x < MID + 150) sim.step(SIM_DT);
      // A ajuns pe culoarul de sus al centrului, după un inamic; formația a trecut de centru și merge mai departe pe al ei.
      const u = f.members.find((m) => m.kind === kind)!;
      [u.x, u.y] = [MID, MID - 170];
      const enemy = dummy(sim, MID, MID - 170 - u.radius - u.stats.range);
      u.retargetIn = 0;
      const from = f.x;
      let farthest = 0;
      for (let i = 0; i < 4 / SIM_DT; i++) {
        sim.step(SIM_DT);
        farthest = Math.max(farthest, dist2(u, enemy));
      }
      expect(u.target, kind).toBe(enemy);
      expect(farthest, kind).toBeLessThan(u.radius + u.stats.range + enemy.radius + 4);
      expect(enemy.hp, kind).toBeLessThan(1e9);
      // Formația nu stă după el (merge tot timpul), iar după luptă vine și el din urmă, pe drumul ei.
      expect(f.fighting, kind).toBe(false);
      expect(f.x - from, kind).toBeGreaterThan(150);
      enemy.alive = false;
      run(sim, 5);
      expect(distToSegment(u, CASTLE_POS[HUMAN], CASTLE_POS[1]), kind).toBeLessThan(40);
    }
  });

  it('formația trecută de o răscruce nu pleacă fără soldații care luptă chiar în urma ei', () => {
    const { sim, f } = aloneOnLane('line', 1, 600);
    while (f.x < MID + 60) sim.step(SIM_DT);
    // Toți au rămas dincoace de centru, pe același drum, lângă un inamic.
    for (const m of f.members) m.x = MID - 140 - m.rank.back;
    const enemy = dummy(sim, MID - 110, MID);
    for (const m of f.members) m.retargetIn = 0;
    run(sim, 1);
    expect(f.fighting).toBe(true);
    const x = f.x;
    run(sim, 8);
    expect(f.x).toBe(x);
    // După luptă vin la ea și pleacă toți mai departe.
    enemy.alive = false;
    run(sim, 10);
    expect(f.x).toBeGreaterThan(x + 50);
    for (const m of f.members) expect(f.x - m.x).toBeLessThan(m.rank.back + 26);
  });

  it('un soldat rămas mult în urmă nu întoarce formația din drum: se luptă singur, apoi vine după ea', () => {
    // Pe același culoar, apoi dincoace de răscruce.
    for (const ahead of [-40, 100]) {
      const { sim, f } = aloneOnLane('line', 1, 600);
      while (f.x < MID + ahead) sim.step(SIM_DT);
      const u = f.members.find((m) => m.kind === 'melee')!;
      u.x = f.x - 300;
      const enemy = dummy(sim, u.x - 30, MID);
      u.retargetIn = 0;
      const others = f.members.filter((m) => m !== u);
      const from = f.x;
      expect(steppedBack(sim, others, 5, (m) => m.x), `${ahead}`).toBeLessThan(4);
      expect(f.x - from, `${ahead}`).toBeGreaterThan(150);
      expect(u.target, `${ahead}`).toBe(enemy);
      expect(enemy.hp, `${ahead}`).toBeLessThan(1e9);
      enemy.alive = false;
      const x = u.x;
      run(sim, 3);
      expect(u.x - x, `${ahead}`).toBeGreaterThan(100);
    }
  });

  it('formația nu pleacă singură cât toți soldații ei se luptă în altă parte', () => {
    const { sim, f } = aloneOnLane('line', 1, 600);
    for (const m of f.members) m.x -= 300;
    const enemy = dummy(sim, f.x - 330, MID);
    for (const m of f.members) m.retargetIn = 0;
    sim.step(SIM_DT);
    const x = f.x;
    run(sim, 8);
    expect(f.x).toBe(x);
    enemy.alive = false;
    run(sim, 12);
    // Îi așteaptă cel mult 5 secunde și după luptă, deci cei mai lenți pot fi încă puțin în urmă.
    expect(f.x).toBeGreaterThan(x + 50);
    for (const m of f.members) expect(f.x - m.x).toBeLessThan(150);
  });

  it('fiecare soldat ține doar de formația lui: oricât s-ar îndepărta, se întoarce la locul lui din ea', () => {
    const { sim } = humanWave('line');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    const u = f.members[0];
    // Fără inamici pe hartă: cu unul lângă el, s-ar lupta întâi cu el.
    for (const o of sim.units) if (o.owner !== HUMAN) o.alive = false;
    u.x = MID;
    u.y = MID;
    run(sim, 0.5);
    expect(u.formation).toBe(f);
    expect(f.members).toContain(u);
    // Se întoarce spre formație (nu se alătură altui grup și nu merge singur pe culoar).
    const before = Math.hypot(u.x - f.x, u.y - f.y);
    run(sim, 1);
    if (!u.target) expect(Math.hypot(u.x - f.x, u.y - f.y)).toBeLessThan(before);
  });

  it('un soldat din formație ajuns pe un culoar cu baraca distrusă rămâne pe el, nu se întoarce la locul lui', () => {
    for (const state of ['în picioare', 'distrusă', 'căzută odată cu castelul'] as const) {
      const ruined = state === 'distrusă';
      const { sim } = humanWave('line');
      const c = sim.players[HUMAN].castle;
      // Formația culoarului din mijloc (spre dreapta, baza 1); soldatul a ajuns, după un inamic, pe cel de jos (spre baza 2).
      const f = sim.formations.find((x) => x.owner === HUMAN && Math.abs(Math.sin(x.heading)) < 0.1)!;
      if (ruined) razeBarracks(sim, HUMAN, 2);
      if (state === 'căzută odată cu castelul') sim.debugDestroy(c, 1);
      sim.nextWaveAt = Infinity;
      for (const u of sim.units) if (!f.members.includes(u)) u.alive = false;
      const u = f.members.find((m) => m.kind === 'melee')!;
      [u.x, u.y] = [c.x, c.y + BASE.groundRadius];
      run(sim, 3);
      expect(u.formation === f, `baraca ${state}`).toBe(!ruined);
      if (!ruined) continue;
      expect(u.targetBase).toBe(2);
      expect(u.y - c.y).toBeGreaterThan(BASE.groundRadius + 60);
      // Tovarășii lui merg mai departe pe drumul lor.
      expect(f.members.length).toBeGreaterThan(2);
      expect(f.targetBase).toBe(1);
    }
  });

  it('un val mare, plecat pe culoarul unei barăci distruse, trece de colț cu toată formația', () => {
    for (const type of FORMATION_IDS) {
      for (const lane of laneTargets(HUMAN)) {
        const sim = eventSim('off');
        sim.players[HUMAN].formation = type;
        const b = sim.barracksOf(HUMAN, lane)!;
        b.levels = { tier: 2, levy: 12 };
        razeBarracks(sim, HUMAN, lane);
        b.wavesMissed = BARRACKS.ruinedWaveEvery - 1;
        sim.wave = 24;
        sim.nextWaveAt = sim.time;
        sim.step(SIM_DT);
        sim.nextWaveAt = Infinity;
        const f = sim.formations.find((x) => x.owner === HUMAN && x.targetBase === lane)!;
        for (const u of sim.units) if (!f.members.includes(u)) u.alive = false;
        const size = f.members.length;
        for (let t = 0; t < 60 && f.waypoint === 0; t++) run(sim, 1);
        expect(f.waypoint).toBeGreaterThan(0);
        run(sim, 3);
        // Cine a rămas mult în urmă după colț e tot pe culoarul lui, și dacă formația și-a schimbat ținta.
        expect(f.members.length, `${type}, culoarul spre ${lane}`).toBe(size);
        sim.debugDestroy(sim.players[lane].castle, HUMAN);
        run(sim, 3);
        expect(f.targetBase).not.toBe(lane);
        expect(f.members.length, `${type}, culoarul spre ${lane}, cu baza căzută`).toBe(size);
      }
    }
  }, 60_000);

  it('după prima luptă, formația se reface fără mașinile de asediu: ele merg pe cont propriu', () => {
    const sim = eventSim();
    sim.players[HUMAN].gold = 10_000;
    buyAtEachBarracks(sim, HUMAN, 'tier');
    buyAtEachBarracks(sim, HUMAN, 'tier');
    runToChoice(sim);
    sim.chooseFormation(HUMAN, 'line');
    while (sim.wave < 2) sim.step(SIM_DT);
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    const siege = f.members.find((m) => m.kind === 'siege')!;
    run(sim, 1);
    const ahead = { x: f.x + Math.cos(f.heading) * 30, y: f.y + Math.sin(f.heading) * 30 };
    const enemy = sim.spawnUnit(0, 'melee', ahead.x, ahead.y);
    enemy.hp = 1e9;
    run(sim, 1);
    expect(f.fighting).toBe(true);
    expect(siege.formation).toBe(f);
    enemy.hp = 0;
    enemy.alive = false;
    run(sim, 1);
    expect(f.fighting).toBe(false);
    expect(siege.formation).toBeNull();
    expect(f.members.every((m) => m.kind !== 'siege')).toBe(true);
  });

  it('un inamic la care nu se poate ajunge pe jos (pe alt culoar, peste câmp) nu oprește formația', () => {
    const { sim } = humanWave('line');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    // Fără alți inamici pe hartă; unul singur, lângă arcași, care nu se mișcă și nu moare.
    for (const u of sim.units) if (u.owner !== HUMAN) u.alive = false;
    const archer = f.members.find((m) => m.kind === 'ranged')!;
    const enemy = sim.spawnUnit(0, 'ranged', archer.x + 60, archer.y);
    enemy.hp = 1e9;
    enemy.stats = { ...enemy.stats, speed: 0, damage: 0 };
    // Drumul drept până la el trece peste câmp (ca de pe un culoar pe altul): nimeni nu poate ajunge la el pe jos.
    const s = sim as unknown as { walkLineClear(from: unknown, t: unknown): boolean };
    const clear = s.walkLineClear.bind(sim);
    s.walkLineClear = (from, t) => (t === enemy ? false : clear(from, t));
    for (const m of f.members) m.retargetIn = 0;
    const pos = { x: f.x, y: f.y };
    run(sim, 1);
    // Arcașii trag în el (din mers), dar formația nu se oprește.
    expect(f.members.some((m) => m.target === enemy)).toBe(true);
    expect(f.fighting).toBe(false);
    expect(Math.hypot(f.x - pos.x, f.y - pos.y)).toBeGreaterThan(15);
  });

  it('un soldat din cetatea proprie trece prin ea la lupta tovarășilor de pe alt culoar', () => {
    const { sim } = humanWave('line');
    const c = sim.players[HUMAN].castle;
    // Formația culoarului din mijloc stă în poarta ei; un inamic (care nu moare) e pe culoarul de jos, chiar lângă turnuri.
    const f = sim.formations.find((x) => x.owner === HUMAN && Math.abs(Math.sin(x.heading)) < 0.1)!;
    f.x = c.x + 170;
    f.y = c.y;
    const soldier = f.members.find((m) => m.kind === 'melee')!;
    const archer = f.members.find((m) => m.kind === 'ranged')!;
    for (const u of sim.units) if (u !== soldier && u !== archer) u.alive = false;
    const enemy = sim.spawnUnit(0, 'melee', c.x + 36, c.y + 200);
    enemy.hp = 1e9;
    enemy.stats = { ...enemy.stats, speed: 0, damage: 0 };
    // Arcașul îl vede și trage în el; soldatul e la locul lui, iar drumul drept până la inamic trece peste iarbă.
    [archer.x, archer.y] = [c.x + 30, c.y + 78];
    [soldier.x, soldier.y] = [f.x, f.y + 10];
    const s = sim as unknown as { walkLineClear(from: unknown, t: unknown): boolean };
    expect(s.walkLineClear(soldier, enemy)).toBe(false);
    archer.retargetIn = 0;
    run(sim, 0.5);
    expect(archer.target).toBe(enemy);
    expect(f.fighting).toBe(true);
    run(sim, 8);
    expect(soldier.target).toBe(enemy);
    expect(Math.hypot(soldier.x - enemy.x, soldier.y - enemy.y)).toBeLessThan(30);
  });

  it('unitățile aliate din formații diferite trec una pe lângă alta (nu se împing)', () => {
    const { sim } = humanWave('line');
    const [f, g] = sim.formations.filter((x) => x.owner === HUMAN);
    const a = f.members[0];
    const c = g.members[0];
    c.x = a.x;
    c.y = a.y;
    sim.step(SIM_DT);
    expect(Math.hypot(a.x - c.x, a.y - c.y)).toBeLessThan(a.radius + c.radius);
  });

  it('mașinile de asediu nu se blochează (de exemplu la cotituri) într-un meci cu formații', () => {
    const sim = new Simulation({
      civs: CIVS4,
      humanSlot: -1,
      seed: 2,
      formationEvent: 1,
      personalities: ['aggressive', 'defensive', 'balanced', 'aggressive'],
    });
    // Pentru fiecare mașină de asediu care nu luptă: de când stă (aproape) pe loc.
    const still = new Map<number, { since: number; x: number; y: number }>();
    // Câte secunde, în total, au stat mașinile de asediu pe loc fără să lupte, după primele 3 secunde de așteptare.
    let stuck = 0;
    for (let i = 0; i < (8 * 60) / SIM_DT && !sim.isOver; i++) {
      sim.step(SIM_DT);
      if (i % 15) continue;
      for (const u of sim.units) {
        if (u.kind !== 'siege') continue;
        const s0 = still.get(u.id);
        if (u.target || !s0 || dist2(u, s0) > 15) still.set(u.id, { since: sim.time, x: u.x, y: u.y });
        else if (sim.time - s0.since > 3) stuck += 0.5;
      }
    }
    expect(stuck).toBeLessThan(20);
  }, 120_000);

  it('formația merge mai departe și când i-au rămas puțini soldați', () => {
    const { sim } = humanWave('line');
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    for (const m of f.members.slice(1)) m.alive = false;
    run(sim, 0.5);
    expect(f.alive).toBe(true);
    expect(f.members).toHaveLength(1);
    expect(f.members[0].formation).toBe(f);
  });

  it('meciurile cu formații se termină, ca și celelalte', () => {
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 3, formationEvent: 4 });
    for (let i = 0; i < (40 * 60) / SIM_DT && !sim.isOver; i++) sim.step(SIM_DT);
    expect(sim.isOver).toBe(true);
  }, 120_000);

  it('zidul de scuturi merge cu pasul mașinilor de asediu cât le are', () => {
    const sim = eventSim();
    sim.players[HUMAN].gold = 10_000;
    buyAtEachBarracks(sim, HUMAN, 'tier');
    buyAtEachBarracks(sim, HUMAN, 'tier');
    runToChoice(sim);
    sim.chooseFormation(HUMAN, 'shieldWall');
    while (sim.wave < 2) sim.step(SIM_DT);
    const f = sim.formations.find((x) => x.owner === HUMAN)!;
    const siege = f.members.find((m) => m.kind === 'siege')!;
    const start = { x: f.x, y: f.y };
    run(sim, 3);
    expect(siege.formation).toBe(f);
    expect(Math.hypot(f.x - start.x, f.y - start.y)).toBeLessThanOrEqual(siege.stats.speed * 3 + 1);
    // Fără asediu: 10% sub pasul celui mai lent soldat.
    expect(FORMATIONS.shieldWall.pace([50, 60])).toBeCloseTo(45, 5);
  });

  it('în formație, nimeni nu rămâne blocat (la colțuri, în cetatea proprie sau în urma formației)', () => {
    // Înainte: arcașii așteptau la colț cât tovarășii lor luptau după colț, soldații întorși de pe alt culoar
    // rămâneau blocați în cetatea proprie, iar mașinile de asediu rămase în urmă tăiau spre colț peste iarbă.
    const sim = new Simulation({ civs: CIVS4, humanSlot: -1, seed: 3, formationEvent: 1 });
    const still = new Map<number, { x: number; y: number; since: number }>();
    let worst = 0;
    while (sim.time < 5 * 60 && !sim.isOver) {
      sim.step(SIM_DT);
      for (const u of sim.units) {
        if (u.kind === 'hero') continue;
        const a = still.get(u.id);
        if (!a || Math.hypot(u.x - a.x, u.y - a.y) > 8 || u.attackFlash > 0) still.set(u.id, { x: u.x, y: u.y, since: sim.time });
        else worst = Math.max(worst, sim.time - a.since);
      }
    }
    expect(worst).toBeLessThan(20);
  }, 120_000);
});


function dist2(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
