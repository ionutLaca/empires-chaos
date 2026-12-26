// Preoții: câte unul pe culoar la fiecare val, cu rol diferit la fiecare imperiu. Haruspexul roman aruncă un fulger
// care sare, preotul viking aduce grindină peste un grup, iar preoții dacilor și ai egiptenilor vindecă.
import { describe, expect, it } from 'vitest';
import { PLAYABLE_CIVS, describeSpell, type CivId } from '../src/game/civs';
import { FIRST_WAVE_DELAY, REINFORCEMENTS, SIM_DT, WAVE_INTERVAL } from '../src/game/config';
import { LEVY_ORDER, UPGRADE_BY_ID } from '../src/game/economy';
import { formationRanks } from '../src/game/formations';
import { Simulation, type Unit } from '../src/game/sim';
import { NetMatch } from '../src/net/netMatch';
import { encodeSnapshot, packSnapshot, unpackSnapshot } from '../src/net/protocol';

/** Un meci în care civilizația dată e pe locul 0, iar calculatorul nu cumpără nimic (toate locurile sunt ale oamenilor). */
function quietMatch(civ: CivId = 'romani'): Simulation {
  const others = (['romani', 'daci', 'egipteni', 'vikingi'] as CivId[]).filter((c) => c !== civ);
  return new Simulation({ civs: [civ, ...others], humanSlot: -1, humanSlots: [0, 1, 2, 3], seed: 7, formationEvent: 'off' });
}

const run = (sim: Simulation, seconds: number) => {
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) sim.step(SIM_DT);
};

/** Preotul civilizației date, gata să-și folosească vraja, în piața din centrul hărții (înainte de primul val nu mai e nimeni). */
function priestIn(civ: CivId): { sim: Simulation; priest: Unit } {
  const sim = quietMatch(civ);
  const priest = sim.spawnUnit(0, 'priest', 900, 900);
  priest.cooldown = 0;
  priest.retargetIn = 0;
  return { sim, priest };
}

/** Un soldat care stă pe loc și nu lovește pe nimeni. */
function dummy(sim: Simulation, owner: number, x: number, y: number, kind: 'melee' | 'siege' = 'melee'): Unit {
  const u = sim.spawnUnit(owner, kind, x, y);
  u.stats = { ...u.stats, speed: 0, damage: 0 };
  return u;
}

const lost = (u: Unit) => u.maxHp - u.hp;
const priestsOf = (sim: Simulation, slot: number) => sim.units.filter((u) => u.owner === slot && u.kind === 'priest');

describe('preoții vin cu armata', () => {
  it('fiecare val aduce un preot pe fiecare culoar, la toate imperiile, încă de la primul val', () => {
    const sim = quietMatch();
    run(sim, FIRST_WAVE_DELAY + 0.1);
    for (const slot of [0, 1, 2, 3]) {
      expect(new Set(priestsOf(sim, slot).map((u) => u.targetBase)).size, `locul ${slot}`).toBe(3);
      expect(priestsOf(sim, slot)).toHaveLength(3);
    }
  });

  it('Reinforcements aduce și el câte un preot pe culoar', () => {
    const sim = quietMatch();
    sim.time = REINFORCEMENTS.firstReady;
    expect(sim.callReinforcements(0)).toBe(true);
    expect(priestsOf(sim, 0)).toHaveLength(3);
  });

  it('Conscription mai recrutează câte un preot la fiecare nivel de Barracks', () => {
    const sim = quietMatch();
    sim.players[0].gold = 1e6;
    run(sim, FIRST_WAVE_DELAY + 0.1);
    /** Câți preoți aduce pe culoar valul următor, după ce cumpărăm tot ce se poate din Conscription. */
    const nextWave = () => {
      while (sim.buy(0, 'levy'));
      const before = new Set(sim.units.map((u) => u.id));
      run(sim, WAVE_INTERVAL);
      return priestsOf(sim, 0).filter((u) => !before.has(u.id)).length / 3;
    };
    expect(nextWave()).toBe(2);
    sim.buy(0, 'tier');
    expect(nextWave()).toBe(3);
    sim.buy(0, 'tier');
    expect(nextWave()).toBe(4);
  });

  it('în formație merge în spate, cu arcașii', () => {
    const kinds = ['melee', 'melee', 'melee', 'ranged', 'ranged', 'priest'] as const;
    for (const id of ['wedge', 'line', 'shieldWall'] as const) {
      const ranks = formationRanks(id, [...kinds]);
      expect(ranks[5].back, id).toBeGreaterThan(ranks[0].back);
      expect(ranks[5].back, id).toBeGreaterThanOrEqual(ranks[3].back);
    }
  });
});

describe('preoții care vindecă (dacii și egiptenii)', () => {
  it('Preotul lui Zalmoxis vindecă un singur aliat: pe cel mai rănit, oriunde ar sta', () => {
    for (const [hurtX, dyingX] of [
      [930, 870],
      [870, 930],
    ]) {
      const { sim } = priestIn('daci');
      const hurt = dummy(sim, 0, hurtX, 900);
      const dying = dummy(sim, 0, dyingX, 900);
      hurt.hp = hurt.maxHp - 100;
      dying.hp = 20;
      sim.step(SIM_DT);
      expect(dying.hp).toBeGreaterThan(20);
      expect(lost(hurt)).toBe(100);
    }
  });

  it('Preotul lui Sekhmet vindecă mai mulți aliați deodată, dar pe fiecare mai puțin decât dacul', () => {
    const healedBy = (civ: CivId) => {
      const { sim } = priestIn(civ);
      const allies = [-60, -30, 30, 60].map((dx) => dummy(sim, 0, 900 + dx, 880));
      for (const a of allies) a.hp = a.maxHp - 100;
      sim.step(SIM_DT);
      return allies.map((a) => 100 - lost(a)).filter((hp) => hp > 0);
    };
    const dacian = healedBy('daci');
    const egyptian = healedBy('egipteni');
    expect(dacian).toHaveLength(1);
    expect(egyptian.length).toBeGreaterThan(2);
    for (const hp of egyptian) expect(hp).toBeLessThan(dacian[0]);
  });

  it('vindecă la nesfârșit, cu pauză între vrăji, dar nimeni nu trece de viața maximă', () => {
    const { sim, priest } = priestIn('daci');
    priest.stats = { ...priest.stats, speed: 0 };
    const ally = dummy(sim, 0, 930, 900);
    ally.hp = ally.maxHp - 60;
    sim.step(SIM_DT);
    const first = 60 - lost(ally);
    run(sim, priest.stats.attackCooldown - 0.2);
    expect(60 - lost(ally)).toBe(first);
    run(sim, 0.3);
    expect(60 - lost(ally)).toBe(2 * first);
    // Rana rămasă e mai mică decât o vrajă: nu o mai irosește pe ea.
    ally.hp = ally.maxHp - 1;
    priest.cooldown = 0;
    sim.step(SIM_DT);
    expect(lost(ally)).toBe(1);
  });

  it('nu vindecă inamicii, mașinile de asediu, pe cei prea departe sau pe el însuși', () => {
    const { sim, priest } = priestIn('egipteni');
    const enemy = dummy(sim, 1, 960, 900);
    const siege = dummy(sim, 0, 930, 900, 'siege');
    const far = dummy(sim, 0, 900, 600);
    for (const u of [priest, enemy, siege, far]) u.hp = 50;
    sim.step(SIM_DT);
    expect([priest, enemy, siege, far].map((u) => u.hp)).toEqual([50, 50, 50, 50]);
  });

  it('vindecă și eroul', () => {
    const { sim } = priestIn('daci');
    const hero = sim.spawnUnit(0, 'hero', 930, 900);
    hero.hp = 500;
    sim.step(SIM_DT);
    // Eroul își reface și singur viața, dar într-un pas doar o fracțiune de punct.
    expect(hero.hp).toBeGreaterThan(510);
  });

  it('nu rănesc pe nimeni și stau în spate, departe de inamici', () => {
    for (const civ of ['daci', 'egipteni'] as CivId[]) {
      const { sim, priest } = priestIn(civ);
      const enemy = dummy(sim, 1, 900, 750);
      run(sim, 2.9);
      expect(lost(enemy), civ).toBe(0);
      const gap = Math.hypot(priest.x - enemy.x, priest.y - enemy.y) - priest.radius - enemy.radius;
      expect(gap, civ).toBeGreaterThan(100);
      expect(gap, civ).toBeLessThan(130);
    }
  });

  it('statisticile numără viața refăcută de preoți', () => {
    const { sim } = priestIn('daci');
    const ally = dummy(sim, 0, 930, 900);
    ally.hp = 50;
    sim.step(SIM_DT);
    expect(ally.hp).toBeGreaterThan(50);
    expect(sim.players[0].stats.healing).toBeCloseTo(ally.hp - 50, 5);
  });

  it('statisticile numără și viața refăcută de abilitatea eroului, dar nu și ce ar trece de maxim', () => {
    const sim = quietMatch('daci');
    const hero = sim.spawnUnit(0, 'hero', 900, 900);
    hero.abilityReadyAt = [Infinity, 0];
    hero.retargetIn = 0;
    // Zece răniți cărora le lipsesc câte 70 (abilitatea lui Decebalus reface mai mult de atât fiecăruia).
    const wounded = Array.from({ length: 10 }, (_, i) => dummy(sim, 0, 860 + i * 9, 870));
    for (const u of wounded) u.hp = u.maxHp - 70;
    sim.step(SIM_DT);
    expect(wounded.map(lost)).toEqual(Array(10).fill(0));
    expect(sim.players[0].stats.healing).toBeCloseTo(700, 5);
  });
});

describe('preoții care atacă (romanii și vikingii)', () => {
  it('fulgerul haruspexului sare de la primul inamic la încă doi, tot mai slab', () => {
    const { sim } = priestIn('romani');
    // Unul în spatele altuia, tot mai departe de preot.
    const foes = [820, 780, 740, 700].map((y) => dummy(sim, 1, 900, y));
    sim.step(SIM_DT);
    expect(lost(foes[0])).toBeGreaterThan(0);
    expect(lost(foes[1])).toBeGreaterThan(0);
    expect(lost(foes[1])).toBeLessThan(lost(foes[0]));
    expect(lost(foes[2])).toBeGreaterThan(0);
    expect(lost(foes[2])).toBeLessThan(lost(foes[1]));
    expect(lost(foes[3])).toBe(0);
  });

  it('fulgerul nu sare la aliați, nici peste o distanță mare', () => {
    const { sim } = priestIn('romani');
    const first = dummy(sim, 1, 900, 820);
    const ally = dummy(sim, 0, 920, 820);
    const far = dummy(sim, 1, 900, 700);
    sim.step(SIM_DT);
    expect(lost(first)).toBeGreaterThan(0);
    expect(lost(ally)).toBe(0);
    expect(lost(far)).toBe(0);
  });

  it('grindina preotului viking lovește la fel tot grupul din jurul țintei, dar nu și pe cei de lângă', () => {
    const { sim } = priestIn('vikingi');
    const group = [dummy(sim, 1, 900, 820), dummy(sim, 1, 915, 815), dummy(sim, 1, 885, 815)];
    const apart = dummy(sim, 1, 960, 790);
    const ally = dummy(sim, 0, 900, 835);
    sim.step(SIM_DT);
    expect(lost(group[0])).toBeGreaterThan(0);
    expect(lost(group[1])).toBeCloseTo(lost(group[0]), 5);
    expect(lost(group[2])).toBeCloseTo(lost(group[0]), 5);
    expect(lost(apart)).toBe(0);
    expect(lost(ally)).toBe(0);
  });

  it('într-o mulțime mare, grindina lovește doar câțiva inamici, printre care sigur ținta', () => {
    const { sim } = priestIn('vikingi');
    const target = dummy(sim, 1, 900, 820);
    const crowd = Array.from({ length: 11 }, (_, i) => dummy(sim, 1, 900 + 9 * Math.cos(i), 806 + 9 * Math.sin(i)));
    sim.step(SIM_DT);
    expect(lost(target)).toBeGreaterThan(0);
    const hit = [target, ...crowd].filter((u) => lost(u) > 0).length;
    expect(hit).toBeGreaterThan(2);
    expect(hit).toBeLessThan(7);
  });

  it('Forged Weapons întărește și vrăjile de atac', () => {
    const damage = (level: number) => {
      const { sim } = priestIn('romani');
      sim.players[0].levels.attack = level;
      const foe = dummy(sim, 1, 900, 820);
      sim.step(SIM_DT);
      return lost(foe);
    };
    expect(damage(5) / damage(0)).toBeCloseTo(1.5, 5);
  });

  it('atacă și turnurile, dar abia le zgârie', () => {
    for (const civ of ['romani', 'vikingi'] as CivId[]) {
      const { sim } = priestIn(civ);
      const tower = sim.players[1].towers[0];
      const priest = sim.spawnUnit(0, 'priest', tower.x - 100, tower.y);
      priest.cooldown = 0;
      priest.retargetIn = 0;
      sim.step(SIM_DT);
      const hit = tower.maxHp - tower.hp;
      expect(hit, civ).toBeGreaterThan(0);
      expect(hit, civ).toBeLessThan(priest.stats.damage / 2);
    }
  });
});

describe('ce află jucătorul despre preoți', () => {
  it('explicația urmează cifrele vrăjii, iar la Conscription apare când urmează un preot', () => {
    for (const civ of PLAYABLE_CIVS) {
      const priest = civ.units.priest;
      const spell = priest.spell!;
      const stronger = { ...priest, damage: 77, spell: spell.type === 'heal' ? { ...spell, amount: 77 } : spell };
      expect(describeSpell(priest), civ.name).not.toContain('77');
      expect(describeSpell(stronger), civ.name).toContain('77');
      const levels = LEVY_ORDER.map((kind, level) => ({ kind, text: UPGRADE_BY_ID.levy.describe(level, civ) }));
      for (const { kind, text } of levels) expect(text.includes(describeSpell(priest)), text).toBe(kind === 'priest');
    }
  });
});

describe('vrăjile se văd pe hartă', () => {
  it('fiecare vrajă pornește de la preot și arată pe cine a atins, apoi dispare', () => {
    const { sim, priest } = priestIn('romani');
    const foes = [820, 780, 740].map((y) => dummy(sim, 1, 900, y));
    sim.step(SIM_DT);
    expect(sim.casts).toHaveLength(1);
    const [from, ...hit] = sim.casts[0].points;
    expect(sim.casts[0].owner).toBe(0);
    expect(Math.hypot(from.x - priest.x, from.y - priest.y)).toBeLessThan(5);
    expect(hit.map((p) => Math.round(p.y))).toEqual(foes.map((f) => Math.round(f.y)));
    run(sim, 1);
    expect(sim.casts).toHaveLength(0);
  });

  it('un preot care nu are pe cine vindeca nu arată nimic', () => {
    const { sim } = priestIn('daci');
    dummy(sim, 0, 930, 900);
    run(sim, 1);
    expect(sim.casts).toHaveLength(0);
  });

  it('în multiplayer, preoții și vrăjile lor ajung în browser, la momentul lor', () => {
    const { sim } = priestIn('daci');
    const ally = dummy(sim, 0, 930, 900);
    ally.hp = 50;
    const online = [true, true, true, true];
    const start = encodeSnapshot(sim, online, [], []);
    const net = new NetMatch({
      t: 'start',
      room: 'test',
      you: 0,
      civs: sim.players.map((p) => p.civ.id),
      humans: [0, 1, 2, 3],
      names: ['A', 'B', 'C', 'D'],
      history: [],
      snap: start,
    });
    expect(net.sim.units.map((u) => u.stats.name)).toEqual(['Priest of Zalmoxis', 'Falx Warrior']);

    sim.step(SIM_DT);
    const cast = sim.casts[0];
    net.receive(unpackSnapshot(packSnapshot(encodeSnapshot(sim, online, [], [], true, sim.casts))));
    expect(net.sim.casts).toHaveLength(1);
    expect(net.sim.casts[0].owner).toBe(0);
    expect(net.sim.casts[0].time).toBeCloseTo(cast.time, 1);
    net.sim.casts[0].points.forEach((p, i) => {
      expect(Math.abs(p.x - cast.points[i].x)).toBeLessThanOrEqual(1);
      expect(Math.abs(p.y - cast.points[i].y)).toBeLessThanOrEqual(1);
    });

    // Vrăjile vechi nu se adună în browser, nici dacă fila stă în fundal (primește stări, dar nu desenează).
    run(sim, 2);
    net.receive(unpackSnapshot(packSnapshot(encodeSnapshot(sim, online, [], []))));
    expect(net.sim.casts).toHaveLength(0);
  });
});
