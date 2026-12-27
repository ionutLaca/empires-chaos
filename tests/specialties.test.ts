// Specialitatea fiecărui imperiu: ce primește în plus, doar el, de la upgrade-urile de la castel. Romanii (apărare): scuturi
// mari care apără armata de săgeți; egiptenii (economie): aur în plus la fiecare unitate ucisă; vikingii (atac): pradă din
// clădirile inamice; dacii (echilibru): daune în plus pentru fiecare nivel la care au ajuns toate upgrade-urile de la castel.
import { describe, expect, it } from 'vitest';
import { CIV_BY_ID, PLAYABLE_CIVS, UNIT_KINDS, type CivId, type UnitKind } from '../src/game/civs';
import { SIM_DT } from '../src/game/config';
import { ECONOMY, EFFECTS, UPGRADE_BY_ID, emptyCastleLevels, type CastleLevels } from '../src/game/economy';
import { describeSpecialty, specialtyNow, specialtyRow, specialtySetRow, specialtySummary, type Specialty } from '../src/game/specialties';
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
function dummy(sim: Simulation, owner: number, kind: UnitKind, x: number, y: number): Unit {
  const u = sim.spawnUnit(owner, kind, x, y);
  u.stats = { ...u.stats, speed: 0, damage: 0 };
  return u;
}

/** Cât pierde o unitate a imperiului de pe locul 0 dintr-o singură lovitură a unui atacator de pe locul 1, în piața din mijloc. */
function hitBy(sim: Simulation, attacker: 'melee' | 'ranged' | 'siege', victim: UnitKind = 'melee'): number {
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
    for (const kind of UNIT_KINDS) {
      sim.players[0].levels.fortify = 0;
      const plain = hitBy(sim, 'ranged', kind);
      for (const level of [1, 3, maxFortify]) {
        sim.players[0].levels.fortify = level;
        expect(hitBy(sim, 'ranged', kind), `${kind}, nivelul ${level}`).toBeCloseTo(plain * (1 - perLevel * level), 5);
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

  it('clădirile nu au scuturi: o săgeată le strică la fel, oricât ar fi Fortify Castle', () => {
    const hitTower = (fortify: number) => {
      const sim = quietMatch('romani');
      sim.players[0].levels.fortify = fortify;
      const [tower] = sim.players[0].towers;
      const archer = sim.spawnUnit(1, 'ranged', tower.x, tower.y - tower.radius - 60);
      archer.stats = { ...archer.stats, speed: 0 };
      archer.cooldown = 0;
      archer.retargetIn = 0;
      let last = tower.hp;
      // Turnul își reface singur din viață, deci căutăm pasul în care o pierde.
      for (let i = 0; i < 60; i++) {
        sim.step(SIM_DT);
        if (tower.hp < last) return Math.round(last - tower.hp);
        last = tower.hp;
      }
      throw new Error('Săgeata nu a ajuns la turn');
    };
    expect(hitTower(maxFortify)).toBe(hitTower(0));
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
    expect(sim.players[0].stats.specialtyGold).toBe(0);
    sim.players[0].levels.trade = 3;
    expect(killGold(sim)).toBeCloseTo(plain * (1 + 3 * perLevel), 5);
    // Partea adusă de specialitate se numără și separat (o arată „i”-ul de la castel).
    expect(sim.players[0].stats.specialtyGold).toBeCloseTo(plain * 3 * perLevel, 5);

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

  it('un imperiu eliminat nu mai primește nimic, deși soldații lui luptă mai departe', () => {
    const sim = quietMatch('egipteni');
    sim.players[0].levels.trade = 3;
    sim.debugDestroy(sim.players[0].castle, 1);
    const { goldEarned } = sim.players[0].stats;
    killGold(sim);
    expect(sim.players[0].stats).toMatchObject({ goldEarned, specialtyGold: 0 });
  });
});

describe('vikingii: pradă din clădirile inamice', () => {
  const { perLevel } = effectOf('vikingi', 'plunder');

  /** Aurul primit pentru o lovitură într-un turn (care nu cade), cât din el e pradă și cât a pierdut turnul. */
  const raid = (civ: CivId, attack: number, trade = 0, sim = quietMatch(civ)) => {
    sim.players[0].levels.attack = attack;
    sim.players[0].levels.trade = trade;
    const [tower] = sim.players[1].towers;
    const soldier = sim.spawnUnit(0, 'melee', tower.x, tower.y + tower.radius + 8);
    soldier.cooldown = 0;
    soldier.retargetIn = 0;
    const gold = goldFrom(sim, () => tower.hp < tower.maxHp);
    return { gold, plunder: sim.players[0].stats.specialtyGold, damage: tower.maxHp - tower.hp };
  };

  it('fiecare lovitură într-o clădire aduce aur, pentru fiecare nivel de Forged Weapons', () => {
    for (const level of [1, 4, 9]) {
      const { gold, plunder, damage } = raid('vikingi', level);
      expect(gold, `nivelul ${level}`).toBeCloseTo(damage * perLevel * level, 5);
      expect(plunder, `nivelul ${level}, numărată și separat`).toBeCloseTo(gold, 5);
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

  it('un imperiu eliminat nu mai pradă, deși soldații lui luptă mai departe', () => {
    const sim = quietMatch('vikingi');
    sim.debugDestroy(sim.players[0].castle, 1);
    const { goldEarned } = sim.players[0].stats;
    expect(raid('vikingi', 5, 0, sim).damage).toBeGreaterThan(0);
    expect(sim.players[0].stats).toMatchObject({ goldEarned, specialtyGold: 0 });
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
  /** Prada, în aur la 1000 de daune. */
  const per1000 = (rate: number) => `${Math.round(rate * 1000)} gold per 1000 damage`;
  /** Cifra care trebuie să apară în explicație, luată din regulile imperiului. */
  const number = (s: Specialty) => (s.type === 'plunder' ? per1000(s.perLevel) : percent(s.perLevel));
  const IDS = ['attack', 'armor', 'fortify', 'trade'] as const;
  /** Rândurile de pe cardurile castelului, la nivelurile date. */
  const rows = (civ: CivId, levels: Partial<CastleLevels> = {}) =>
    Object.fromEntries(
      IDS.flatMap((id) => {
        const row = specialtyRow(CIV_BY_ID[civ], { ...emptyCastleLevels(), ...levels }, id);
        return row ? [[id, row.text]] : [];
      }),
    );

  it('explicația spune upgrade-ul și cifra din reguli; pe scurt, doar upgrade-ul', () => {
    // La daci regula e pentru toate upgrade-urile de la castel, deci nu are de ce să le numească.
    const upgrades: Record<string, string> = { romani: 'Fortify Castle', daci: 'castle upgrades', egipteni: 'Trade Routes', vikingi: 'Forged Weapons' };
    for (const civ of PLAYABLE_CIVS) {
      const s = civ.specialty!;
      const upgrade = upgrades[civ.id];
      expect(describeSpecialty(civ), civ.id).toContain(upgrade);
      expect(describeSpecialty(civ), civ.id).toContain(number(s));
      expect(specialtySummary(civ), civ.id).toContain(upgrade);
    }
    // La vikingi mai contează un upgrade, care o slăbește.
    for (const text of [describeSpecialty(CIV_BY_ID.vikingi), specialtySummary(CIV_BY_ID.vikingi)]) expect(text).toContain('Trade Routes');
    // Civilizația de test nu are specialitate.
    expect(specialtySummary(CIV_BY_ID.atlanti)).toBe('');
    expect(describeSpecialty(CIV_BY_ID.atlanti)).toBe('');
  });

  it('la castel, rândul apare doar pe cardul de care ține specialitatea; la daci, unul singur, deasupra tuturor', () => {
    expect(Object.keys(rows('romani'))).toEqual(['fortify']);
    expect(Object.keys(rows('egipteni'))).toEqual(['trade']);
    expect(Object.keys(rows('vikingi'))).toEqual(['attack']);
    // Pe carduri, rândul dacilor ar apărea și ar dispărea la fiecare cumpărătură, iar cardurile s-ar muta sub deget.
    expect(rows('daci')).toEqual({});
    expect(rows('atlanti')).toEqual({});
    for (const { id } of PLAYABLE_CIVS) {
      const row = specialtySetRow(CIV_BY_ID[id], emptyCastleLevels());
      if (id === 'daci') expect(row).not.toBeNull();
      else expect(row, id).toBeNull();
    }
    expect(specialtySetRow(CIV_BY_ID.atlanti, emptyCastleLevels())).toBeNull();
  });

  it('rândul de pe card arată cât ai și cât vei avea după următorul nivel; la maxim, doar cât ai', () => {
    const { perLevel: guard } = effectOf('romani', 'arrowGuard');
    const { perLevel: kill } = effectOf('egipteni', 'killGold');
    const { maxLevel } = UPGRADE_BY_ID.fortify;
    expect(rows('romani').fortify).toContain(`0% → ${percent(guard)}`);
    expect(rows('romani', { fortify: 2 }).fortify).toContain(`${percent(2 * guard)} → ${percent(3 * guard)}`);
    expect(rows('romani', { fortify: maxLevel }).fortify).toContain(percent(maxLevel * guard));
    expect(rows('romani', { fortify: maxLevel }).fortify).not.toContain('→');
    expect(rows('egipteni', { trade: 2 }).trade).toContain(`+${percent(2 * kill)} → +${percent(3 * kill)}`);
    expect(rows('egipteni', { trade: maxLevel }).trade).toContain(`+${percent(maxLevel * kill)}`);
    expect(rows('egipteni', { trade: maxLevel }).trade).not.toContain('→');
  });

  it('rândul dacilor spune cât primesc acum și la ce nivel trebuie să ajungă toate patru', () => {
    const { perLevel } = effectOf('daci', 'unity');
    const row = (...[attack, armor, fortify, trade]: number[]) => specialtySetRow(CIV_BY_ID.daci, { attack, armor, fortify, trade });
    expect(row(0, 0, 0, 0)).toContain(`+${percent(perLevel)} damage once all four reach level 1`);
    expect(row(3, 0, 2, 1)).toBe(row(0, 0, 0, 0));
    expect(row(3, 1, 2, 1)).toContain(`+${percent(perLevel)} damage now, +${percent(2 * perLevel)} once all four reach level 2`);
    // Când Fortify Castle și Trade Routes sunt la maxim, bonusul nu mai are cum să crească.
    const { maxLevel } = UPGRADE_BY_ID.trade;
    expect(row(9, 8, maxLevel, maxLevel)).toContain(`+${percent(perLevel * maxLevel)} damage (max)`);
    expect(row(4, 8, maxLevel, maxLevel)).toContain('reach level 5');
  });

  it('la vikingi, și Trade Routes spune cât scade prada, cât are ce scădea', () => {
    const { perLevel } = effectOf('vikingi', 'plunder');
    const g = (levels: number) => Math.round(levels * perLevel * 1000);
    const at = (attack: number, trade: number) => rows('vikingi', { attack, trade });
    expect(at(2, 0).attack).toContain(`${g(2)} → ${g(3)} g per 1000 damage`);
    expect(at(2, 2).attack).toContain(`0 → ${g(1)} g per 1000 damage`);
    expect(at(2, 0).trade).toContain(`+${ECONOMY.incomePerTrade} gold/s, but Plunder ${g(2)} → ${g(1)} g`);
    expect(at(2, 2).trade).toBeUndefined();
    // E o pierdere, nu un bonus: cardul o scrie cu gri, nu cu auriu.
    expect(specialtyRow(CIV_BY_ID.vikingi, { ...emptyCastleLevels(), attack: 2 }, 'trade')!.loss).toBe(true);
    expect(specialtyRow(CIV_BY_ID.vikingi, { ...emptyCastleLevels(), attack: 2 }, 'attack')!.loss).toBeFalsy();
    // Cu Trade Routes în față, nivelul următor de arme încă nu aduce nimic: rândul spune de unde începe prada.
    expect(at(1, 3).attack).toContain('starts at level 4');
    // La nivelul maxim nu mai e un nivel următor: rămâne cât primești acum (depinde și de Trade Routes, deci nu „max”).
    const { maxLevel } = UPGRADE_BY_ID.attack;
    expect(at(maxLevel, 1).attack).toContain(`${g(maxLevel - 1)} g per 1000 damage`);
    expect(at(maxLevel, 1).attack).not.toMatch(/→|max/);
    expect(at(maxLevel, UPGRADE_BY_ID.trade.maxLevel).trade).toBeUndefined();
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
