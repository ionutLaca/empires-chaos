// Cum se așază unitățile în luptă: cine luptă stă pe loc, nimeni nu împinge pe nimeni, iar cine vine ocolește.
import { describe, expect, it } from 'vitest';
import { BARRACKS, MAP_MARGIN, SIM_DT, WORLD_SIZE } from '../src/game/config';
import type { UnitKind } from '../src/game/civs';
import { CASTLE_POS, NODES, dist } from '../src/game/map';
import { Simulation, type Formation, type Unit } from '../src/game/sim';
import { detour, isClear, type Obstacle } from '../src/game/steering';

const MID = WORLD_SIZE / 2;

describe('ocolirea celor care stau pe loc', () => {
  const at = { x: 0, y: 0 };
  const goal = { x: 100, y: 0 };
  const post = (x: number, y: number, clear = 8): Obstacle => ({ x, y, clear });

  it('contează doar cine stă în față, aproape și în drum', () => {
    expect(isClear(at, goal, [], 20)).toBe(true);
    expect(isClear(at, goal, [post(15, 0)], 20)).toBe(false);
    expect(isClear(at, goal, [post(15, 6)], 20)).toBe(false);
    expect(isClear(at, goal, [post(15, 9), post(-10, 0), post(60, 0)], 20)).toBe(true);
    // De un obstacol lipit se poate trece pe margine, dar nu prin el.
    expect(isClear(at, goal, [post(0, 7)], 20)).toBe(true);
    expect(isClear(at, goal, [post(7, 0)], 20)).toBe(false);
  });

  it('se abate exact cât trebuie, pe partea cerută', () => {
    const wall = [post(16, 0)];
    const half = Math.asin(8 / 16);
    expect(detour(at, goal, wall, 20, 2, 1)).toBeCloseTo(half, 5);
    expect(detour(at, goal, wall, 20, 2, -1)).toBeCloseTo(half, 5);
    // Un al doilea obstacol, pe o singură parte, o lungește doar pe aceea.
    const longer = [...wall, post(14, 12)];
    expect(detour(at, goal, longer, 20, 2, 1)).toBeGreaterThan(half + 0.5);
    expect(detour(at, goal, longer, 20, 2, -1)).toBeCloseTo(half, 5);
  });

  it('spune când nu e loc', () => {
    const ring = Array.from({ length: 8 }, (_, i) => post(12 * Math.cos((i * Math.PI) / 4), 12 * Math.sin((i * Math.PI) / 4)));
    expect(detour(at, goal, ring, 20, 2.4, 1)).toBe(Infinity);
    expect(detour(at, goal, ring, 20, 2.4, -1)).toBe(Infinity);
    // Și când ar trebui să se întoarcă prea mult din drum.
    expect(detour(at, goal, [post(9, 0)], 20, 0.5, 1)).toBe(Infinity);
  });
});

describe('lupta corp la corp', () => {
  /** Un meci fără valuri și fără calculator, cu unități care nu mor. */
  function field() {
    const sim = new Simulation({ civs: ['romani', 'daci', 'egipteni', 'vikingi'], humanSlot: -1, seed: 11, formationEvent: 'off' });
    Object.assign(sim, { spawnWave: () => undefined, ais: [] });
    const put = (owner: number, kind: UnitKind, x: number, y: number) => Object.assign(sim.spawnUnit(owner, kind, MID + x, MID + y), { hp: 1e7, maxHp: 1e7 });
    /** Un grup pe rânduri de câte cinci, la stânga locului dat. */
    const group = (owner: number, kind: UnitKind, n: number, x: number) =>
      Array.from({ length: n }, (_, i) => put(owner, kind, x - 13 * Math.floor(i / 5), ((i % 5) - 2) * 13));
    const run = (seconds: number, each?: () => void) => {
      for (let i = 0; i < seconds / SIM_DT; i++) {
        sim.step(SIM_DT);
        each?.();
      }
    };
    return { sim, put, group, run };
  }
  const spot = (u: Unit) => ({ x: u.x, y: u.y });
  const gap = (a: Unit, b: Unit) => Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
  const hits = (a: Unit, b: Unit) => gap(a, b) <= a.stats.range;

  it('cine luptă nu e mutat de nimeni, oricâți vin peste el', () => {
    const { put, group, run } = field();
    const me = put(0, 'melee', -12, 0);
    const foe = put(1, 'heavy', 12, 0);
    run(2);
    const places = [spot(me), spot(foe)];
    const late = [...group(0, 'heavy', 10, -60), ...group(0, 'ranged', 5, -100), ...group(2, 'melee', 5, 90)];
    run(8, () => expect([spot(me), spot(foe)]).toEqual(places));
    expect(late.some((u) => hits(u, foe))).toBe(true);
  });

  it('la număr egal se bat unu la unu', () => {
    const { group, run } = field();
    const left = group(0, 'melee', 5, -40);
    const right = group(1, 'melee', 5, 40);
    run(3);
    for (const u of [...left, ...right]) expect(hits(u, u.target as Unit)).toBe(true);
    expect(new Set(left.map((u) => u.target)).size).toBe(5);
    expect(new Set(right.map((u) => u.target)).size).toBe(5);
  });

  it('când sunt mai mulți, înconjoară inamicul', () => {
    const { put, group, run } = field();
    const foe = put(1, 'melee', 0, 0);
    const pack = group(0, 'melee', 6, -90);
    run(5);
    expect(pack.filter((u) => hits(u, foe))).toHaveLength(6);
    // Pe toate părțile lui: nicăieri nu rămâne liberă o jumătate de cerc.
    const angles = pack.map((u) => Math.atan2(u.y - foe.y, u.x - foe.x)).sort((a, b) => a - b);
    const free = angles.map((a, i) => (i === 0 ? a + 2 * Math.PI - angles[5] : a - angles[i - 1]));
    expect(Math.max(...free)).toBeLessThan(Math.PI);
  });

  it('cine n-are loc așteaptă la rând, fără să împingă și fără să se plimbe', () => {
    const { put, group, run } = field();
    const foe = put(1, 'melee', 0, 0);
    const pack = group(0, 'heavy', 16, -90);
    run(6);
    const places = pack.map(spot);
    const waiting = pack.filter((u) => !hits(u, foe));
    expect(waiting.length).toBeGreaterThan(5);
    expect(waiting.every((u) => u.queued)).toBe(true);
    run(3);
    expect(pack.map(spot)).toEqual(places);
    for (const a of pack) for (const b of pack) if (a.id < b.id) expect(gap(a, b)).toBeGreaterThan(-1);
  });

  it('când cade unul din față, altul de la rând îi ia locul', () => {
    const { put, group, run } = field();
    const foe = put(1, 'melee', 0, 0);
    const pack = group(0, 'heavy', 12, -90);
    run(6);
    const waiting = pack.filter((u) => !hits(u, foe));
    pack.find((u) => hits(u, foe))!.alive = false;
    run(2);
    expect(waiting.filter((u) => hits(u, foe)).length).toBeGreaterThan(0);
  });

  it('doi care vor același loc nu rămân unul peste altul', () => {
    const { put, run } = field();
    const foe = put(1, 'melee', 0, 0);
    const pair = [put(0, 'heavy', -40, 1), put(0, 'heavy', -40, -1)];
    run(4);
    expect(pair.every((u) => u.planted && hits(u, foe))).toBe(true);
    expect(gap(pair[0], pair[1])).toBeGreaterThan(0);
  });

  it('arcașii trag fiecare de pe locul lui, nu unii peste alții', () => {
    const { put, group, run } = field();
    put(1, 'heavy', 60, 0);
    const archers = group(0, 'ranged', 15, -120);
    run(6);
    for (const u of archers) expect(u.planted).toBe(true);
    for (const a of archers) for (const b of archers) if (a.id < b.id) expect(gap(a, b)).toBeGreaterThan(-1);
  });

  it('o mașină de asediu lată nu rămâne agățată în colțul ierbii', () => {
    const { sim, put, run } = field();
    // Pe marginea culoarului de jos, cu inamicul drept în sus pe celălalt culoar: centrul ei ar avea loc, roțile nu.
    const corner = { x: 230 - MID, y: 1570 - MID };
    const siege = put(2, 'siege', corner.x + 39, corner.y - 30);
    const foe = put(3, 'melee', corner.x + 32, corner.y - 560);
    foe.stats = { ...foe.stats, speed: 0 };
    const start = siege.y;
    run(6, () => Object.assign(siege, { target: foe, retargetIn: 1 }));
    expect(sim.units).toContain(siege);
    expect(start - siege.y).toBeGreaterThan(80);
  });

  it('cine luptă pe ruinele unei barăci iese la pas când începe reclădirea și luptă mai departe lângă șantier', () => {
    const { sim, put, run } = field();
    const b = sim.players[0].barracks[0];
    for (const x of [b, ...sim.players[0].towers.filter((t) => t.gate === b.gate)]) Object.assign(x, { alive: false, hp: 0 });
    const pair = [put(0, 'melee', b.x - MID - 9, b.y - MID), put(1, 'melee', b.x - MID + 9, b.y - MID)];
    run(2);
    expect(pair.every((u) => u.planted && u.target === pair[1 - pair.indexOf(u)])).toBe(true);

    sim.players[0].gold = BARRACKS.rebuildCost;
    expect(sim.rebuild(0, b.lane)).toBe(true);
    let last = pair.map(spot);
    run(1.5, () => {
      const now = pair.map(spot);
      // Nimeni nu e aruncat afară: la un pas al simulării merge cel mult cât ar alerga.
      for (const i of [0, 1]) expect(Math.hypot(now[i].x - last[i].x, now[i].y - last[i].y)).toBeLessThan(3.5);
      last = now;
    });
    run(BARRACKS.rebuildTime - 3, () => {
      for (const u of pair) expect(Math.hypot(u.x - b.x, u.y - b.y)).toBeGreaterThan(b.radius + u.radius - 0.01);
    });
    expect(b.alive).toBe(false);
    expect(pair.every((u) => u.planted) && hits(pair[0], pair[1])).toBe(true);
  });

  /** Un loc de pe culoarul de sus, la jumătatea lui: `along` de-a lungul culoarului, `across` de-a latul lui (cel mult ±40). */
  const onLane = (along: number, across: number) => [(MID + WORLD_SIZE - MAP_MARGIN) / 2 - MID + along, MAP_MARGIN - MID + across] as const;

  it('oricine trece printre arcașii lui, oricât de deși ar sta, fără să-i mute', () => {
    const { put, run } = field();
    const across = [-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5].map((i) => 9.1 * i);
    const foes = across.map((a) => put(1, 'heavy', ...onLane(50, a)));
    for (const f of foes) f.stats = { ...f.stats, speed: 0 };
    // Patru rânduri de arcași, pe toată lățimea culoarului, la distanța la care se așază ei singuri.
    const archers = [0, -9.1, -18.2, -27.3].flatMap((x) => across.map((a) => Object.assign(put(0, 'ranged', ...onLane(x, a)), { retargetIn: 0 })));
    run(1);
    const places = archers.map(spot);
    expect(archers.every((u) => u.planted)).toBe(true);
    const late = (['melee', 'heavy', 'hero', 'melee'] as UnitKind[]).map((kind, i) => put(0, kind, ...onLane(-60, 24 * i - 36)));
    late.push(put(0, 'siege', ...onLane(-160, 0)));
    run(9);
    expect(late.map((u) => `${u.kind}: ${hits(u, u.target as Unit)}`)).toEqual(['melee: true', 'heavy: true', 'hero: true', 'melee: true', 'siege: true']);
    expect(archers.map(spot)).toEqual(places);
  });

  it('când se întâlnesc două armate pe culoar, nimeni nu așteaptă la rând cu un inamic lângă el', () => {
    const { sim, put, run } = field();
    const army = (owner: number, dir: number) => {
      for (let i = 0; i < 48; i++) put(owner, i % 3 === 2 ? 'heavy' : 'melee', ...onLane(dir * (30 + 12 * Math.floor(i / 6)), ((i % 6) - 2.5) * 12.5));
      for (let i = 0; i < 18; i++) put(owner, 'ranged', ...onLane(dir * (140 + 12 * Math.floor(i / 6)), ((i % 6) - 2.5) * 12.5));
    };
    army(0, -1);
    army(1, 1);
    run(4);
    const idle = new Map<number, number>();
    let longest = 0;
    run(10, () => {
      for (const u of sim.units) {
        const waits = !(u.target && hits(u, u.target as Unit)) && sim.units.some((o) => o.owner !== u.owner && hits(u, o));
        idle.set(u.id, waits ? (idle.get(u.id) ?? 0) + SIM_DT : 0);
        longest = Math.max(longest, idle.get(u.id)!);
      }
    });
    expect(longest).toBeLessThan(1);
    for (const u of sim.units) if (u.queued) expect(hits(u, u.target as Unit)).toBe(false);
  });

  it('o mulțime de arcași se așază repede, fără să se oprească unul în altul, și nu se tot mută după un loc mai bun', () => {
    const { put, run } = field();
    const foes = [-1, 0, 1].map((i) => put(1, 'heavy', ...onLane(60, 26 * i)));
    for (const f of foes) f.stats = { ...f.stats, speed: 0 };
    const crowd = Array.from({ length: 70 }, (_, i) =>
      put(0, i % 7 === 6 ? 'priest' : 'ranged', ...onLane(-60 - 11 * Math.floor(i / 7), ((i % 7) - 3) * 10.5)),
    );
    run(6);
    let walked = 0;
    run(3, () => crowd.forEach((u) => (walked += Math.hypot(u.stepX, u.stepY))));
    expect(walked).toBe(0);
    // Nu toți au loc cât ar vrea, dar niciunul nu stă mai aproape de altul decât jumătate din distanța la care s-ar atinge.
    for (const u of crowd) for (const o of crowd) if (o !== u) expect(dist(u, o)).toBeGreaterThan((u.radius + o.radius) / 2);
  });

  it('cine merge pe culoar trece pe lângă cei care stau', () => {
    const { sim, put, run } = field();
    // Un șir de arcași care trag în ceva din fața lor, de-a latul drumului.
    const foe = put(1, 'heavy', 100, 0);
    foe.stats = { ...foe.stats, speed: 0 };
    const row = [-2, -1, 0, 1, 2].map((i) => put(0, 'ranged', 30, i * 11));
    run(2);
    const places = row.map(spot);
    const soldier = put(0, 'melee', 5, 0);
    run(4);
    expect(hits(soldier, foe)).toBe(true);
    expect(row.map(spot)).toEqual(places);
    expect(sim.units).toHaveLength(7);
  });

  it('doi aliați care vin unul spre altul trec unul pe lângă altul', () => {
    const { put, run } = field();
    const foes = [put(1, 'heavy', -70, 0), put(1, 'heavy', 70, 0)];
    for (const f of foes) f.stats = { ...f.stats, speed: 0 };
    const pair = [put(0, 'melee', -20, 0), put(0, 'melee', 20, 0)];
    // Fiecare are treabă cu inamicul din spatele celuilalt.
    pair.forEach((u, i) => Object.assign(u, { target: foes[1 - i], retargetIn: Infinity }));
    run(4);
    expect(pair.map((u, i) => hits(u, foes[1 - i]))).toEqual([true, true]);
  });

  it('soldații care așteaptă îi fac loc eroului lor', () => {
    const { put, run } = field();
    const foe = put(1, 'heavy', ...onLane(60, 0));
    // Un rând de soldați fără treabă, de-a latul culoarului, fără loc de trecut printre ei.
    const row = [-3, -2, -1, 0, 1, 2, 3].map((i) => put(0, 'melee', ...onLane(0, 11 * i)));
    for (const u of [foe, ...row]) u.stats = { ...u.stats, speed: 0 };
    const hero = put(0, 'hero', ...onLane(-60, 0));
    run(5);
    expect(hits(hero, foe)).toBe(true);
  });

  it('cine are locul ocupat de altul se oprește lângă el, nu se plimbă în jurul lui', () => {
    const { sim, put, run } = field();
    const guard = put(0, 'melee', 0, 0);
    put(1, 'heavy', 14, 0);
    run(1);
    expect(guard.planted).toBe(true);
    const late = put(0, 'melee', -60, 3);
    let walked = 0;
    for (let i = 0; i < 4 / SIM_DT; i++) {
      const at = spot(late);
      sim['walkTo'](late, guard.x, guard.y, late.stats.speed, SIM_DT);
      if (i > 2 / SIM_DT) walked += dist(late, at);
    }
    expect(walked).toBeLessThan(1);
    expect(gap(late, guard)).toBeLessThan(4);
  });

  /** O formație de opt soldați care pleacă din cetatea de la începutul drumului. */
  const march = (sim: Simulation, route: number[]): Formation => {
    const [from, to] = route.map((n) => NODES[n]);
    const far = dist(from, to);
    const dir = { x: (to.x - from.x) / far, y: (to.y - from.y) / far };
    sim['spawnFormation'](sim.players[route[0]], 'line', route, route.at(-1)!, Array<UnitKind>(8).fill('melee'), from, dir, 160);
    return sim.formations.at(-1)!;
  };

  it('o formație nu pornește și oprește lupta la nesfârșit pentru un inamic la care n-ajunge de pe drumul ei', () => {
    const { sim, put, run } = field();
    // Formația urcă pe culoar, iar inamicul stă lângă poarta dinspre centru: se vede, dar e departe de drumul ei.
    const f = march(sim, [3, 7, 0]);
    const from = f.y;
    const foe = put(1, 'heavy', CASTLE_POS[3].x + 140 - MID, CASTLE_POS[3].y - 80 - MID);
    foe.stats = { ...foe.stats, speed: 0 };
    let turns = 0;
    let seen = false;
    let before = f.fighting;
    run(4, () => {
      if (f.fighting !== before) turns++;
      before = f.fighting;
      seen ||= f.members.some((m) => m.target === foe);
    });
    expect(seen).toBe(true);
    expect(turns).toBe(0);
    expect(from - f.y).toBeGreaterThan(120);
  });

  it('în formație, cine are locul pe iarbă așteaptă pe drum, cât mai aproape de el', () => {
    const { sim } = field();
    const f = march(sim, [2, 6, 3]);
    // Formația tocmai a trecut de colț, iar locul lui a rămas în afara culoarului.
    Object.assign(f, { x: 242, y: 1540, heading: -Math.PI / 2, waypoint: 1, segmentStart: NODES[6] });
    // El vine din urmă, de pe culoarul de dinainte de colț.
    const u = Object.assign(f.members[0], { x: 340, y: 1580, rank: { ...f.members[0].rank, back: 75, side: 39 } });
    let walked = 0;
    for (let i = 0; i < 4 / SIM_DT; i++) {
      const at = spot(u);
      sim['keepRank'](u, f, SIM_DT);
      if (i > 2 / SIM_DT) walked += dist(u, at);
    }
    expect(walked).toBeLessThan(1);
    expect(dist(u, { x: 281, y: 1615 })).toBeLessThan(15);
  });

  it('în formație, cine a ajuns la colț înaintea locului lui nu se întoarce pe culoarul de pe care a venit', () => {
    const { sim } = field();
    const f = march(sim, [2, 6, 3]);
    Object.assign(f, { x: 242, y: 1540, heading: -Math.PI / 2, waypoint: 1, segmentStart: NODES[6] });
    const u = Object.assign(f.members[0], { x: 241, y: 1580, rank: { ...f.members[0].rank, back: 75, side: 39 } });
    for (let i = 0; i < 2 / SIM_DT; i++) sim['keepRank'](u, f, SIM_DT);
    expect(spot(u)).toEqual({ x: 241, y: 1580 });
    // Formația merge mai departe, iar când locul lui ajunge la el, pleacă și el.
    f.y = 1440;
    for (let i = 0; i < 2 / SIM_DT; i++) sim['keepRank'](u, f, SIM_DT);
    expect(u.y).toBeLessThan(1530);
  });

  it('cine își pierde ținta pleacă din loc: nu mai e înfipt din pasul acela', () => {
    const { sim, put, run } = field();
    const archer = put(0, 'ranged', 0, 0);
    const foe = put(1, 'heavy', 60, 0);
    foe.stats = { ...foe.stats, speed: 0 };
    run(1);
    expect(archer.planted).toBe(true);
    // Inamicul ajunge pe iarbă, dincolo de bătaia arcului, iar arcașul tocmai se uită din nou după ținte.
    Object.assign(foe, { x: MID + 135, y: MID + 135 });
    archer.retargetIn = 0;
    sim.step(SIM_DT);
    expect(archer.target).toBeNull();
    expect(archer.stepX !== 0 || archer.stepY !== 0).toBe(true);
    expect(archer.planted).toBe(false);
  });

  it('într-un meci adevărat, cine luptă de pe loc nu merge, iar cine merge nu e înfipt', () => {
    const sim = new Simulation({ civs: ['romani', 'daci', 'egipteni', 'vikingi'], humanSlot: -1, seed: 3, formationEvent: 1 });
    let wrong = 0;
    let marching = 0;
    while (sim.time < 150) {
      sim.step(SIM_DT);
      marching = Math.max(marching, sim.formations.length);
      for (const u of sim.units) if (u.planted && (u.stepX !== 0 || u.stepY !== 0)) wrong++;
    }
    expect(marching).toBeGreaterThan(3);
    expect(wrong).toBe(0);
  }, 30_000);
});
