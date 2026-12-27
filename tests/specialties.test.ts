// Specialitatea fiecărui imperiu: ce primește în plus, doar el, de la upgrade-urile de la castel. Romanii (apărare): scuturi
// mari care apără armata de săgeți; egiptenii (economie): aur în plus la fiecare unitate ucisă; vikingii (atac): pradă din
// clădirile inamice; dacii (echilibru): daune în plus pentru fiecare nivel la care au ajuns toate upgrade-urile de la castel.
import { describe, expect, it } from 'vitest';
import { CIV_BY_ID, PLAYABLE_CIVS, type CivId } from '../src/game/civs';
import { SIM_DT } from '../src/game/config';
import { ECONOMY, EFFECTS, UPGRADE_BY_ID, emptyCastleLevels } from '../src/game/economy';
import { describeSpecialty, specialtyLine, specialtyNow, specialtySummary, type Specialty } from '../src/game/specialties';
import { Simulation, type Unit } from '../src/game/sim';
import { encodeSnapshot, packSnapshot, unpackSnapshot } from '../src/net/protocol';
import { NetMatch } from '../src/net/netMatch';

const OTHERS = (civ: CivId) => (['romani', 'daci', 'egipteni', 'vikingi'] as CivId[]).filter((c) => c !== civ);

/** Un meci în care civilizația dată e pe locul 0 și nimeni nu cumpără nimic singur (toate locurile sunt ale oamenilor). */
function quietMatch(civ: CivId, ...rest: CivId[]): Simulation {
  const civs = [civ, ...rest, ...OTHERS(civ)].slice(0, 4);
  return new Simulation({ civs, humanSlot: -1, humanSlots: [0, 1, 2, 3], seed: 7, formationEvent: 'off' });
}

/** Un soldat care stă pe loc și nu lovește pe nimeni. */
function dummy(sim: Simulation, owner: number, kind: 'melee' | 'ranged' | 'heavy', x: number, y: number): Unit {
  const u = sim.spawnUnit(owner, kind, x, y);
  u.stats = { ...u.stats, speed: 0, damage: 0 };
  return u;
}

/** Cât pierde o unitate a imperiului de pe locul 0 dintr-o singură lovitură a unui atacator de pe locul 1, în piața din mijloc. */
function hitBy(sim: Simulation, attacker: 'melee' | 'ranged' | 'siege', victim: 'melee' | 'ranged' = 'melee'): number {
  sim.units.length = 0;
  const target = dummy(sim, 0, victim, 900, 900);
  const foe = sim.spawnUnit(1, attacker, 900 + (attacker === 'melee' ? 12 : 60), 900);
  foe.stats = { ...foe.stats, speed: 0 };
  foe.cooldown = 0;
  foe.retargetIn = 0;
  for (let i = 0; i < 60 && target.hp === target.maxHp; i++) sim.step(SIM_DT);
  expect(target.hp).toBeLessThan(target.maxHp);
  return target.maxHp - target.hp;
}

const effectOf = <T extends Specialty['type']>(civ: CivId, type: T): Extract<Specialty, { type: T }> => {
  const s = CIV_BY_ID[civ].specialty;
  expect(s?.type).toBe(type);
  return s as Extract<Specialty, { type: T }>;
};

describe('specialitatea fiecărui imperiu', () => {
  it('fiecare imperiu din meniu are alta, cu alt stil de joc', () => {
    expect(PLAYABLE_CIVS.map((c) => c.specialty?.style)).toEqual(['Defense', 'Balance', 'Economy', 'Attack']);
    expect(new Set(PLAYABLE_CIVS.map((c) => c.specialty!.name)).size).toBe(4);
  });
});

describe('romanii: scuturi mari contra săgeților', () => {
  const { perLevel } = effectOf('romani', 'arrowGuard');
  const maxFortify = UPGRADE_BY_ID.fortify.maxLevel;

  it('fiecare nivel de Fortify Castle micșorează daunele săgeților, pentru toată armata', () => {
    const sim = quietMatch('romani');
    const plain = { melee: hitBy(sim, 'ranged'), ranged: hitBy(sim, 'ranged', 'ranged') };
    for (const level of [1, 3, maxFortify]) {
      sim.players[0].levels.fortify = level;
      for (const kind of ['melee', 'ranged'] as const) {
        expect(hitBy(sim, 'ranged', kind), `${kind}, nivelul ${level}`).toBeCloseTo(plain[kind] * (1 - perLevel * level), 5);
      }
    }
    // Nici la nivelul maxim nu ajung să nu mai simtă săgețile: trece măcar o treime din daune.
    expect(1 - perLevel * maxFortify).toBeGreaterThan(1 / 3);
  });

  it('și săgețile turnurilor se opresc în scuturi, dar nu și pietrele castelului', () => {
    /** Cât pierde un Legionar dintr-o lovitură a turnului (sau a castelului) de pe locul 1. */
    const shotBy = (from: 'tower' | 'castle', fortify: number) => {
      const sim = quietMatch('romani');
      sim.players[0].levels.fortify = fortify;
      const { castle, towers } = sim.players[1];
      const shooter = from === 'castle' ? castle : towers[0];
      for (const b of [castle, ...towers]) if (b !== shooter) b.cooldown = 1e9;
      const u = dummy(sim, 0, 'melee', shooter.x, shooter.y + shooter.radius + 60);
      for (let i = 0; i < 60 && u.hp === u.maxHp; i++) sim.step(SIM_DT);
      expect(u.hp, from).toBeLessThan(u.maxHp);
      return u.maxHp - u.hp;
    };
    expect(shotBy('tower', maxFortify)).toBeCloseTo(shotBy('tower', 0) * (1 - perLevel * maxFortify), 5);
    expect(shotBy('castle', maxFortify)).toBeCloseTo(shotBy('castle', 0), 5);
  });

  it('nu ajută la loviturile de aproape și la pietrele mașinilor de asediu', () => {
    const sim = quietMatch('romani');
    const before = [hitBy(sim, 'melee'), hitBy(sim, 'siege')];
    sim.players[0].levels.fortify = maxFortify;
    expect([hitBy(sim, 'melee'), hitBy(sim, 'siege')]).toEqual(before);
  });

  it('celelalte imperii nu au scuturile: departe de cetate, Fortify Castle nu le apără armata de săgeți', () => {
    for (const { id } of PLAYABLE_CIVS.filter((c) => c.id !== 'romani')) {
      const sim = quietMatch(id);
      const before = hitBy(sim, 'ranged');
      sim.players[0].levels.fortify = maxFortify;
      expect(hitBy(sim, 'ranged'), id).toBeCloseTo(before, 5);
    }
  });
});

/** Cât aur primește jucătorul de pe locul 0 dintr-o faptă, în afară de venitul pe secundă. */
function goldFrom(sim: Simulation, done: () => boolean): number {
  const me = sim.players[0];
  const gold = me.gold;
  const from = sim.time;
  for (let i = 0; i < 90 && !done(); i++) sim.step(SIM_DT);
  expect(done()).toBe(true);
  return me.gold - gold - sim.income(0) * (sim.time - from);
}

/** Aurul primit de jucătorul de pe locul 0 când un pedestraș de-al lui ucide un arcaș inamic. */
function killGold(sim: Simulation): number {
  sim.units.length = 0;
  const victim = dummy(sim, 1, 'ranged', 900, 900);
  victim.hp = 1;
  const soldier = sim.spawnUnit(0, 'melee', 912, 900);
  soldier.cooldown = 0;
  soldier.retargetIn = 0;
  return goldFrom(sim, () => !victim.alive);
}

describe('egiptenii: aur în plus la fiecare unitate ucisă', () => {
  const { perLevel } = effectOf('egipteni', 'killGold');

  it('fiecare nivel de Trade Routes mărește aurul pentru ucideri, doar la egipteni', () => {
    const sim = quietMatch('egipteni');
    const plain = killGold(sim);
    expect(plain).toBeCloseTo(CIV_BY_ID.romani.units.ranged.bounty, 5);
    sim.players[0].levels.trade = 3;
    expect(killGold(sim)).toBeCloseTo(plain * (1 + 3 * perLevel), 5);

    const roman = quietMatch('romani');
    roman.players[0].levels.trade = 3;
    expect(killGold(roman)).toBeCloseTo(plain, 5);
  });

  it('nu și pentru clădiri', () => {
    const sim = quietMatch('egipteni');
    sim.players[0].levels.trade = 5;
    const [tower] = sim.players[1].towers;
    tower.hp = 1;
    const soldier = sim.spawnUnit(0, 'melee', tower.x, tower.y + tower.radius + 8);
    soldier.cooldown = 0;
    soldier.retargetIn = 0;
    expect(goldFrom(sim, () => !tower.alive)).toBeCloseTo(ECONOMY.towerBounty, 5);
  });
});

describe('vikingii: pradă din clădirile inamice', () => {
  const { perLevel } = effectOf('vikingi', 'plunder');

  /** Aurul primit pentru o lovitură într-un turn (care nu cade) și cât a pierdut turnul. */
  const raid = (civ: CivId, attack: number, trade = 0) => {
    const sim = quietMatch(civ);
    sim.players[0].levels.attack = attack;
    sim.players[0].levels.trade = trade;
    const [tower] = sim.players[1].towers;
    const soldier = sim.spawnUnit(0, 'melee', tower.x, tower.y + tower.radius + 8);
    soldier.cooldown = 0;
    soldier.retargetIn = 0;
    const gold = goldFrom(sim, () => tower.hp < tower.maxHp);
    return { gold, damage: tower.maxHp - tower.hp };
  };

  it('fiecare lovitură într-o clădire aduce aur, pentru fiecare nivel de Forged Weapons', () => {
    for (const level of [1, 4, 9]) {
      const { gold, damage } = raid('vikingi', level);
      expect(gold, `nivelul ${level}`).toBeCloseTo(damage * perLevel * level, 5);
    }
    expect(raid('vikingi', 0).gold).toBeCloseTo(0, 5);
    expect(raid('daci', 4).gold).toBeCloseTo(0, 5);
  });

  it('contează doar nivelurile de peste Trade Routes: cine face comerț pradă mai puțin', () => {
    for (const [attack, trade, counted] of [
      [6, 1, 5],
      [6, 4, 2],
      [3, 3, 0],
      [2, 5, 0],
    ]) {
      const { gold, damage } = raid('vikingi', attack, trade);
      expect(gold, `Forged Weapons ${attack}, Trade Routes ${trade}`).toBeCloseTo(damage * perLevel * counted, 5);
    }
  });

  it('prada vine doar din viața luată: ultima lovitură nu aduce mai mult decât a mai rămas din clădire', () => {
    const sim = quietMatch('vikingi');
    sim.players[0].levels.attack = 5;
    const [tower] = sim.players[1].towers;
    tower.hp = 2;
    const soldier = sim.spawnUnit(0, 'melee', tower.x, tower.y + tower.radius + 8);
    soldier.cooldown = 0;
    soldier.retargetIn = 0;
    expect(goldFrom(sim, () => !tower.alive)).toBeCloseTo(ECONOMY.towerBounty + 2 * perLevel * 5, 5);
  });
});

describe('dacii: daune în plus când toate upgrade-urile de la castel cresc împreună', () => {
  const { perLevel } = effectOf('daci', 'unity');
  const IDS = ['attack', 'armor', 'fortify', 'trade'] as const;

  /** De câte ori sunt mai mari daunele unui soldat decât fără niciun upgrade. */
  const power = (civ: CivId, levels: readonly number[], kind: 'melee' | 'ranged' | 'hero' = 'melee') => {
    const sim = quietMatch(civ);
    IDS.forEach((id, i) => (sim.players[0].levels[id] = levels[i]));
    const u = sim.spawnUnit(0, kind, 900, 900);
    return sim.unitDamage(u) / u.stats.damage;
  };

  it('contează cel mai mic dintre cele patru niveluri, pentru toată armata', () => {
    for (const [levels, together] of [
      [[0, 0, 0, 0], 0],
      [[3, 3, 3, 0], 0],
      [[1, 1, 1, 1], 1],
      [[4, 2, 3, 5], 2],
      [[10, 10, 5, 5], 5],
    ] as const) {
      const weapons = 1 + EFFECTS.attackPerLevel * levels[0];
      for (const kind of ['melee', 'ranged', 'hero'] as const) {
        expect(power('daci', levels, kind), `${kind}, ${levels}`).toBeCloseTo(weapons + perLevel * together, 5);
      }
    }
  });

  it('celelalte imperii nu îl au: la ele lovesc mai tare doar armele', () => {
    for (const { id } of PLAYABLE_CIVS.filter((c) => c.id !== 'daci')) {
      expect(power(id, [4, 4, 4, 4]), id).toBeCloseTo(1 + EFFECTS.attackPerLevel * 4, 5);
    }
  });
});

describe('textele specialităților', () => {
  const percent = (x: number) => `${Math.round(x * 100)}%`;
  /** Prada, în aur la 100 de daune. */
  const per1000 = (rate: number) => `${Math.round(rate * 1000)} gold per 1000 damage`;
  /** Cifra care trebuie să apară în explicație, luată din regulile imperiului. */
  const number = (s: Specialty) => (s.type === 'plunder' ? per1000(s.perLevel) : percent(s.perLevel));

  it('explicația are numele, upgrade-ul și cifra din reguli; pe scurt, doar upgrade-ul', () => {
    // La daci regula e pentru toate upgrade-urile de la castel, deci nu are de ce să le numească.
    const upgrades: Record<string, string> = { romani: 'Fortify Castle', daci: 'astle upgrade', egipteni: 'Trade Routes', vikingi: 'Forged Weapons' };
    for (const civ of PLAYABLE_CIVS) {
      const s = civ.specialty!;
      const upgrade = upgrades[civ.id];
      expect(describeSpecialty(civ), civ.id).toContain(upgrade);
      expect(describeSpecialty(civ), civ.id).toContain(number(s));
      expect(specialtySummary(civ), civ.id).toContain(upgrade);
    }
    // La vikingi mai contează un upgrade, care o slăbește.
    for (const text of [describeSpecialty(CIV_BY_ID.vikingi), specialtySummary(CIV_BY_ID.vikingi)]) expect(text).toContain('Trade Routes');
  });

  it('la castel, rândul apare doar pe upgrade-ul de care ține specialitatea', () => {
    const levels = emptyCastleLevels();
    const lines = (civ: CivId) => (['attack', 'armor', 'fortify', 'trade'] as const).filter((id) => specialtyLine(CIV_BY_ID[civ], levels, id) !== null);
    expect(lines('romani')).toEqual(['fortify']);
    expect(lines('egipteni')).toEqual(['trade']);
    expect(lines('vikingi')).toEqual(['attack']);
    expect(lines('daci')).toEqual(['attack', 'armor', 'fortify', 'trade']);
    // Civilizația de test nu are specialitate.
    expect(lines('atlanti')).toEqual([]);
    expect(specialtySummary(CIV_BY_ID.atlanti)).toBe('');
    expect(describeSpecialty(CIV_BY_ID.atlanti)).toBe('');
  });

  it('rândul dacilor stă pe upgrade-urile rămase în urmă, cele care țin bonusul pe loc', () => {
    const { perLevel } = effectOf('daci', 'unity');
    const rows = (...[attack, armor, fortify, trade]: number[]) => {
      const levels = { attack, armor, fortify, trade };
      return (['attack', 'armor', 'fortify', 'trade'] as const).flatMap((id) => {
        const line = specialtyLine(CIV_BY_ID.daci, levels, id);
        return line === null ? [] : [[id, line] as const];
      });
    };
    expect(rows(0, 0, 0, 0).map(([id]) => id)).toEqual(['attack', 'armor', 'fortify', 'trade']);
    expect(rows(3, 1, 2, 1).map(([id]) => id)).toEqual(['armor', 'trade']);
    for (const [, line] of rows(3, 1, 2, 1)) {
      expect(line).toContain(percent(perLevel));
      expect(line).toContain('level 2');
    }
    // Când Fortify Castle și Trade Routes sunt la maxim, bonusul nu mai are cum să crească: rândul spune cât e.
    const { maxLevel } = UPGRADE_BY_ID.trade;
    const done = rows(9, 8, maxLevel, maxLevel);
    expect(done.map(([id]) => id)).toEqual(['fortify', 'trade']);
    for (const [, line] of done) expect(line).toContain(`${percent(perLevel * maxLevel)} damage`);
  });

  it('pe un card ajuns la nivelul maxim, rândul spune cât primești cu totul', () => {
    const maxed = { attack: 10, armor: 10, fortify: 5, trade: 5 };
    const { perLevel: guard } = effectOf('romani', 'arrowGuard');
    const { perLevel: kill } = effectOf('egipteni', 'killGold');
    expect(specialtyLine(CIV_BY_ID.romani, maxed, 'fortify')).toContain(percent(5 * guard));
    expect(specialtyLine(CIV_BY_ID.egipteni, maxed, 'trade')).toContain(percent(5 * kill));
  });

  it('rândul vikingilor stă și pe Trade Routes, cât are ce scădea din pradă', () => {
    const { perLevel } = effectOf('vikingi', 'plunder');
    const line = (id: 'attack' | 'trade', attack: number, trade: number) =>
      specialtyLine(CIV_BY_ID.vikingi, { ...emptyCastleLevels(), attack, trade }, id);
    expect(line('attack', 2, 0)).toContain(`+${per1000(perLevel)}`);
    expect(line('attack', 2, 2)).toContain(`+${per1000(perLevel)}`);
    expect(line('trade', 2, 0)).toContain(`-${per1000(perLevel)}`);
    expect(line('trade', 2, 2)).toBeNull();
    // Cu Trade Routes în față, nivelul următor de arme încă nu aduce nimic: rândul spune de unde începe prada.
    expect(line('attack', 1, 3)).toContain('level 4');
    expect(line('attack', 1, 3)).not.toContain('+');
    // La nivelul maxim nu mai e un nivel următor: rămâne cât primești acum (depinde și de Trade Routes, deci nu „max”).
    const { maxLevel } = UPGRADE_BY_ID.attack;
    expect(line('attack', maxLevel, 1)).toContain(per1000(perLevel * (maxLevel - 1)));
    expect(line('attack', maxLevel, 1)).not.toMatch(/\+|max/);
    expect(line('trade', maxLevel, UPGRADE_BY_ID.trade.maxLevel)).toBeNull();
  });

  it('„Now” arată cât primește acum: procentul din reguli și aurul adus până acum', () => {
    const now = (id: CivId, levels: object, specialtyGold = 0) =>
      specialtyNow({ civ: CIV_BY_ID[id], levels: { ...emptyCastleLevels(), ...levels }, stats: { specialtyGold } });
    const { perLevel: guard } = effectOf('romani', 'arrowGuard');
    const { perLevel: kill } = effectOf('egipteni', 'killGold');
    const { perLevel: loot } = effectOf('vikingi', 'plunder');
    expect(now('romani', { fortify: 2 })).toContain(percent(2 * guard));
    expect(now('egipteni', { trade: 2 }, 339.6)).toContain(percent(2 * kill));
    expect(now('egipteni', { trade: 2 }, 339.6)).toContain('340 gold');
    expect(now('vikingi', { attack: 4, trade: 1 }, 120)).toContain(per1000(3 * loot));
    expect(now('vikingi', { attack: 4, trade: 1 }, 120)).toContain('120 gold');
    const { perLevel: unity } = effectOf('daci', 'unity');
    expect(now('daci', { attack: 3, armor: 2, fortify: 2, trade: 4 })).toContain(percent(2 * unity));
    // Până nu cumpără upgrade-ul de care ține (dacii, pe toate patru), nu au ce arăta.
    for (const id of ['romani', 'daci', 'egipteni', 'vikingi', 'atlanti'] as CivId[]) expect(now(id, {}), id).toBe('');
    expect(now('daci', { attack: 3, armor: 2, fortify: 2 })).toBe('');
  });
});

describe('în multiplayer', () => {
  it('aurul adus de specialitate ajunge și în browser, pentru explicația de la castel', () => {
    const sim = quietMatch('egipteni');
    const online = [true, true, true, true];
    const net = new NetMatch({
      t: 'start',
      room: 'camera',
      you: 0,
      civs: sim.players.map((p) => p.civ.id),
      humans: [0, 1, 2, 3],
      names: ['A', 'B', 'C', 'D'],
      history: [],
      snap: encodeSnapshot(sim, online, [], []),
    });
    sim.players[0].levels.trade = 2;
    sim.players[0].stats.specialtyGold = 55;
    net.receive(unpackSnapshot(packSnapshot(encodeSnapshot(sim, online, [], []))));
    expect(specialtyNow(net.sim.players[0])).toBe(specialtyNow(sim.players[0]));
    expect(specialtyNow(net.sim.players[0])).toContain('55 gold');
  });
});
