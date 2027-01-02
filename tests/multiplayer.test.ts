// Testează serverul de camere cu clienți WebSocket adevărați (fără browser).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { RoomServer } from '../server/rooms';
import { BARRACKS, PACE, SIM_DT, WAVE_INTERVAL } from '../src/game/config';
import { heroXpToNext } from '../src/game/heroes';
import { Simulation } from '../src/game/sim';
import { MP_PATH, MP_VERSION, applyPlayers, readServerMsg, type ClientMsg, type ServerMsg, type Snapshot } from '../src/net/protocol';

let http: Server;
let rooms: RoomServer;
const sockets: WebSocket[] = [];

async function startServer(): Promise<string> {
  http = createServer();
  rooms = new RoomServer();
  rooms.attach(http);
  await new Promise<void>((r) => http.listen(0, r));
  return `ws://127.0.0.1:${(http.address() as AddressInfo).port}${MP_PATH}${MP_VERSION}`;
}

afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  rooms?.close();
  await new Promise((r) => http?.close(r));
});

/** Un client de test: ține toate mesajele primite și poate aștepta unul anume. */
async function client(url: string) {
  const ws = new WebSocket(url);
  sockets.push(ws);
  const inbox: ServerMsg[] = [];
  const waiters: { pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }[] = [];
  ws.on('message', (d, binary) => {
    const m = readServerMsg(binary ? (d as Buffer) : d.toString());
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(m);
    }
  });
  await new Promise((r) => ws.once('open', r));
  return {
    ws,
    send: (m: ClientMsg) => ws.send(JSON.stringify(m)),
    next<T extends ServerMsg['t']>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true) {
      return new Promise<Extract<ServerMsg, { t: T }>>((resolve, reject) => {
        const p = (m: ServerMsg) => m.t === t && pred(m as Extract<ServerMsg, { t: T }>);
        waiters.push({ pred: p, resolve: resolve as (m: ServerMsg) => void });
        setTimeout(() => reject(new Error(`timeout waiting for ${t}`)), 6000);
      });
    },
  };
}

describe('multiplayer rooms', { timeout: 15_000 }, () => {
  it('asks a page that was open since before the last update to reload, instead of letting it draw the wrong units', async () => {
    const url = await startServer();
    for (const old of [url.split('?')[0], `${url.split('?')[0]}?v=1`]) {
      const ws = new WebSocket(old);
      sockets.push(ws);
      const reason = await new Promise<string>((resolve, reject) => {
        ws.on('close', (_code, why) => resolve(why.toString()));
        setTimeout(() => reject(new Error('the server kept the old page connected')), 1500);
      });
      expect(reason).toMatch(/updated.*Reload the page/);
      // Aplicația instalată pe telefon n-are buton de reîncărcare: mesajul spune ce faci acolo.
      expect(reason).toMatch(/close and reopen the app/);
    }
  });

  it('creates a room with a UUID, others join with it, AI fills the empty places', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const lobbyA = await a.next('lobby');
    expect(lobbyA.room).toMatch(/^[0-9a-f-]{36}$/);
    expect(lobbyA.you).toBe(0);
    expect(lobbyA.host).toBe(0);

    const b = await client(url);
    b.send({ t: 'join', room: lobbyA.room, name: 'Bogdan', token: 'token-bogdan-1' });
    const lobbyB = await b.next('lobby');
    expect(lobbyB.you).toBe(1);
    expect(lobbyB.slots.map((s) => s?.name ?? null)).toEqual(['Ana', 'Bogdan', null, null]);

    // Mai mulți jucători pot alege aceeași civilizație.
    a.send({ t: 'civ', civ: 'daci' });
    await b.next('lobby', (m) => m.slots[0]?.civ === 'daci');
    b.send({ t: 'civ', civ: 'daci' });
    await a.next('lobby', (m) => m.slots[1]?.civ === 'daci');

    // Doar gazda poate porni meciul.
    b.send({ t: 'start' });
    a.send({ t: 'start' });
    const [startA, startB] = await Promise.all([a.next('start'), b.next('start')]);
    expect(startA.civs.slice(0, 2)).toEqual(['daci', 'daci']);
    expect(startB.civs).toEqual(startA.civs);
    // Calculatorul primește civilizațiile rămase, fără dubluri.
    expect(new Set(startA.civs).size).toBe(3);
    expect(startA.humans).toEqual([0, 1]);
    expect(startB.you).toBe(1);
    // Timpul 0 îi spune browserului că meciul abia începe: doar atunci coboară camera de la toată harta.
    expect(startB.snap.time).toBe(0);

    // Locurile 2 și 3 sunt ale calculatorului: cumpără singure upgrade-uri, starea vine de 9 ori pe secundă.
    const snap = await a.next('snap', (m) => m.wave > 0);
    expect(snap.players.map((p) => p.human)).toEqual([true, true, false, false]);
    expect(snap.units.length).toBeGreaterThan(0);

    // Un al cincilea jucător nu mai poate intra după start.
    const c = await client(url);
    c.send({ t: 'join', room: lobbyA.room, name: 'Cezar', token: 'token-cezar-1' });
    expect((await c.next('error')).message).toMatch(/already started/);
  });

  it('runs the match at the same calm pace as a singleplayer one', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');
    const game = rooms.rooms.get(room)!;
    const before = game.sim!.time;
    // Bucla serverului întârzie uneori: ritmul iese la fel și din bucăți neregulate. (100 de bucăți = 3,25 secunde.)
    for (let i = 0; i < 100; i++) game.tick(i % 2 ? 20 : 45);
    expect(Math.abs(game.sim!.time - before - 3.25 * PACE)).toBeLessThan(2 * SIM_DT);
  });

  it('answers a click with the very next step, without waiting for the regular state', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');
    const game = rooms.rooms.get(room)!;
    const socket = game.slots[0]!.socket!;
    const sent = vi.spyOn(socket, 'send');
    /** Câte stări pleacă la un pas al meciului. */
    const step = () => {
      const before = sent.mock.calls.length;
      game.tick((SIM_DT / PACE) * 1000 + 0.01);
      return sent.mock.calls.length - before;
    };
    while (step() === 0);
    expect([step(), step(), step(), step()]).toEqual([0, 1, 0, 1]);
    game.command(socket, { t: 'buy', id: 'trade' });
    // Răspunsul pleacă imediat, apoi stările își reiau ritmul, fără trafic în plus.
    expect([step(), step(), step()]).toEqual([1, 0, 1]);
    // O comandă refuzată (nu mai e aur) nu schimbă nimic, deci nici nu trimite ceva: altfel, cine apasă întruna ar dubla
    // traficul.
    game.command(socket, { t: 'buy', id: 'trade' });
    expect([step(), step()]).toEqual([0, 1]);
  });

  it('applies purchases on the server and hands a disconnected empire to the AI until the player returns', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    const b = await client(url);
    b.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    await a.next('lobby', (m) => m.slots[1] !== null);
    a.send({ t: 'start' });
    await b.next('start');

    // Aurul de start ajunge pentru un nivel de Trade.
    b.send({ t: 'buy', id: 'trade' });
    const bought = await a.next('snap', (m) => m.players[1].levels.trade === 1);
    expect(bought.events.some((e) => e.type === 'upgrade' && e.slot === 1)).toBe(true);

    b.ws.close();
    const away = await a.next('snap', (m) => !m.players[1].human);
    expect(away.players[1].online).toBe(false);

    const back = await client(url);
    back.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    const again = await back.next('start');
    expect(again.you).toBe(1);
    expect(again.snap.time).toBeGreaterThan(0); // reintră într-un meci început, deci direct pe castelul lui
    expect(again.snap.players[1].human).toBe(true);
    expect(again.snap.players[1].levels.trade).toBeGreaterThanOrEqual(1);
  });

  it('runs the castle ability on the server when a player asks for it', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');

    const sim = rooms.rooms.get(room)!.sim!;
    const c = sim.players[0].castle;
    // Fără să așteptăm un minut: abilitatea e gata acum, iar un inamic stă lângă castel.
    sim.players[0].wrathReadyAt = sim.time;
    const enemy = sim.spawnUnit(1, 'melee', c.x, c.y + 150);
    a.send({ t: 'wrath' });
    const snap = await a.next('snap', (m) => m.events.some((e) => e.type === 'wrath'));
    expect(snap.events).toContainEqual(expect.objectContaining({ type: 'wrath', slot: 0 }));
    expect(enemy.alive).toBe(false);
    expect(snap.players[0].wrath).toBeGreaterThan(snap.time);
  });

  it('buys the hero on the server and sends him down the chosen lane', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');

    const sim = rooms.rooms.get(room)!.sim!;
    sim.players[0].gold = 1000;
    a.send({ t: 'hero', lane: 2, hero: 1 });
    const snap = await a.next('snap', (m) => m.events.some((e) => e.type === 'hero'));
    expect(snap.events).toContainEqual({ type: 'hero', slot: 0, hero: 1, lane: 2 });
    // Doar al doilea erou a fost cumpărat; fiecare își are starea lui.
    expect(snap.players[0].heroes.map((h) => h.bought)).toEqual([0, 1]);
    // Așteptarea pornește abia când moare eroul; nivelul ajunge și el la clienți.
    expect(snap.players[0].heroes[1].ready).toBeLessThanOrEqual(snap.time);
    expect(snap.players[0].heroes[1].level).toBe(1);
    expect(sim.heroOf(0, 1)?.targetBase).toBe(2);
    expect(sim.heroOf(0, 0)).toBeUndefined();
  });

  it('buys at a barracks only for its lane, and ignores a missing or wrong lane', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');

    const sim = rooms.rooms.get(room)!.sim!;
    const me = sim.players[0];
    me.gold = 5000;
    // Fără culoar, propria bază, culoare care nu există sau care nu sunt numere întregi; abia ultimul e bun.
    a.send({ t: 'buy', id: 'levy' });
    for (const lane of [0, 7, -1, 1.5, '2', null] as number[]) a.send({ t: 'buy', id: 'levy', lane });
    a.send({ t: 'buy', id: 'levy', lane: 2 });
    const snap = await a.next('snap', (m) => m.events.some((e) => e.type === 'upgrade' && e.slot === 0));
    expect(snap.events.filter((e) => e.type === 'upgrade' && e.slot === 0)).toEqual([{ type: 'upgrade', slot: 0, id: 'levy', level: 1, lane: 2 }]);
    expect(snap.players[0].barracks.map(([, , , tier, levy]) => [tier, levy])).toEqual(me.barracks.map((b) => [0, b.lane === 2 ? 1 : 0]));
  });

  it('rebuilds a destroyed barracks on the server, and everybody sees it fall and rise', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    const b = await client(url);
    b.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    await a.next('lobby', (m) => m.slots[1] !== null);
    a.send({ t: 'start' });
    await b.next('start');

    const sim = rooms.rooms.get(room)!.sim!;
    const i = sim.players[0].barracks.findIndex((x) => x.lane === 2);
    sim.players[0].gold = 1000;
    const ruined = sim.players[0].barracks[i];
    Object.assign(ruined, { hp: 0, alive: false, wavesMissed: 1 });
    // O copie a meciului, ca în pagina celuilalt jucător: arată ce știe serverul.
    const page = new Simulation({ civs: sim.players.map((p) => p.civ.id), humanSlot: -1, formationEvent: 'off' });
    const show = (snap: Snapshot) => {
      applyPlayers(page, snap);
      // Pagina desenează puțin în urma serverului.
      page.time = snap.time - 0.1;
      const at = page.barracksOf(0, 2)!;
      return { alive: at.alive, hp: at.hp, missed: at.wavesMissed, left: page.rebuildLeft(0, 2), wave: page.nextWaveIn(0, 2) };
    };
    const down = show(await b.next('snap', (m) => m.players[0].barracks[i][2] === 0));
    expect(down).toMatchObject({ alive: false, hp: 0, missed: 1, left: null });
    // Rândul următor îl pierde și pe acesta, abia al doilea de acum încolo pleacă.
    expect(down.wave).toBeGreaterThan(WAVE_INTERVAL);

    // Un culoar greșit nu reclădește nimic; al ei, da, cu aurul celui care a cerut.
    a.send({ t: 'rebuild', lane: 9 });
    a.send({ t: 'rebuild', lane: 2 });
    const started = await b.next('snap', (m) => m.events.some((e) => e.type === 'rebuildStarted'));
    expect(started.events).toContainEqual({ type: 'rebuildStarted', slot: 0, lane: 2 });
    expect(show(started).left).toBeGreaterThan(BARRACKS.rebuildTime - 1);
    expect(show(started).left).toBeLessThanOrEqual(BARRACKS.rebuildTime);
    expect(sim.players[0].gold).toBeLessThan(1000 - BARRACKS.rebuildCost + 50);
    // E gata (aici, fără să așteptăm toată durata).
    ruined.rebuiltAt = sim.time;
    const up = await b.next('snap', (m) => m.events.some((e) => e.type === 'barracksRebuilt'));
    expect(up.events).toContainEqual({ type: 'barracksRebuilt', slot: 0, lane: 2 });
    expect(show(up)).toMatchObject({ alive: true, hp: BARRACKS.hp, missed: 0, left: null });
  });

  it('sends hero experience in whole points, so a level never looks reached before it is', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');

    // Uciderile armatei aduc fracțiuni de punct: cu 29,95 din 30, jucătorul vede încă 29, nu 30.
    rooms.rooms.get(room)!.sim!.players[0].heroes[1].xp = heroXpToNext(1) - 0.05;
    const snap = await a.next('snap', (m) => m.players[0].heroes[1].xp! > 0);
    expect(snap.players[0].heroes[1].xp).toBe(heroXpToNext(1) - 1);
  });

  it('sends every spell of the priests exactly once', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'civ', civ: 'daci' });
    a.send({ t: 'start' });
    await a.next('start');

    // Un preot și doi răniți, înainte de primul val: cinci vrăji, câte una la fiecare zecime de secundă.
    const sim = rooms.rooms.get(room)!.sim!;
    const priest = sim.spawnUnit(0, 'priest', 900, 900);
    priest.stats = { ...priest.stats, speed: 0, attackCooldown: 0.1 };
    priest.cooldown = 0;
    const wounded = sim.spawnUnit(0, 'melee', 930, 900);
    wounded.stats = { ...wounded.stats, speed: 0 };
    const spell = priest.stats.spell!;
    if (spell.type !== 'heal') throw new Error('the Dacian priest should heal');
    wounded.hp = wounded.maxHp - 5 * spell.amount;

    const healedAt: number[] = [];
    await a.next('snap', (m) => {
      for (const [caster, ...healed] of m.casts ?? []) if (caster === priest.id && healed.includes(wounded.id)) healedAt.push(m.time);
      return m.time > 1.5;
    });
    expect(wounded.hp).toBe(wounded.maxHp);
    expect(healedAt).toHaveLength(5);
  });

  it('rejects unknown room codes', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'join', room: '00000000-0000-4000-8000-000000000000', name: 'X', token: 'token-x-12345' });
    expect((await a.next('error')).message).toMatch(/No room/);
  });
});

describe('rematch in the same room', { timeout: 15_000 }, () => {
  type Client = Awaited<ReturnType<typeof client>>;
  const lobbyWhere = (c: Client, pred: (m: Extract<ServerMsg, { t: 'lobby' }>) => boolean) => c.next('lobby', pred);

  /** Ana (gazda, cu dacii) și Bogdan (la întâmplare) într-un meci pornit. */
  async function match() {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    const b = await client(url);
    b.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    a.send({ t: 'civ', civ: 'daci' });
    await lobbyWhere(b, (m) => m.slots[0]?.civ === 'daci' && m.you === 1);
    a.send({ t: 'start' });
    await Promise.all([a.next('start'), b.next('start')]);
    return { url, a, b, room, game: rooms.rooms.get(room)! };
  }
  type Match = Awaited<ReturnType<typeof match>>;

  /** Termină meciul și așteaptă ca amândoi să afle că s-a redeschis camera. */
  async function finish({ a, b, game }: Match) {
    const both = [a, b].map((c) => lobbyWhere(c, (m) => !!m.slots[m.you]?.results));
    game.sim!.winner = 0;
    return Promise.all(both);
  }

  const fall = (game: Match['game'], slot: number) => (game.sim!.players[slot].castle.alive = false);

  it('opens the room again after the match, and everybody comes back when they are done with the results', async () => {
    const m = await match();
    const { a, b, room, game } = m;
    const last = a.next('snap', (s) => s.winner === 0);
    const [lobbyA] = await finish(m);
    expect((await last).winner).toBe(0); // finalul ajunge înaintea lobby-ului
    expect(lobbyA).toMatchObject({ room, started: false });
    // Imperiul ales rămâne; cine l-a lăsat la întâmplare primește altul, tot la întâmplare.
    expect(lobbyA.slots.map((s) => s && [s.name, s.civ, s.results])).toEqual([['Ana', 'daci', true], ['Bogdan', null, true], null, null]);
    expect(rooms.gamesRunning()).toBe(0);

    // Bogdan vine primul, deci el poate porni: altfel ar aștepta după Ana, care se uită încă la statistici.
    b.send({ t: 'rematch' });
    expect(await lobbyWhere(a, (x) => x.slots[1]?.results === false)).toMatchObject({ host: 1 });
    a.send({ t: 'rematch' });
    expect(await lobbyWhere(b, (x) => x.slots[0]?.results === false)).toMatchObject({ host: 1 });

    a.send({ t: 'start' }); // nu mai e gazda
    b.send({ t: 'start' });
    const [startA, startB] = await Promise.all([a.next('start'), b.next('start')]);
    expect(startA).toMatchObject({ room, humans: [0, 1] });
    expect(startA.history.map((h) => h.time)).toEqual([0]);
    expect(startA.civs[0]).toBe('daci');
    expect(startB.snap.time).toBe(0);
    // Meciul nou merge ca primul: stările vin, cu statistici, iar evenimentele lui nu se amestecă cu ale celui vechi.
    const snap = await a.next('snap', (s) => s.players[0].stats !== undefined);
    expect(snap.time).toBeLessThan(3);
    expect(game.running).toBe(true);
  });

  it('lets the computer play for someone still at the results, until they join the rematch', async () => {
    const m = await match();
    const { a, b, game } = m;
    await finish(m);
    a.send({ t: 'rematch' });
    await lobbyWhere(a, (x) => !x.slots[0]?.results);
    const told = lobbyWhere(b, (x) => x.started);
    const got: string[] = [];
    b.ws.on('message', (_d, binary) => got.push(binary ? 'snap' : 'text'));
    a.send({ t: 'start' });
    expect((await a.next('start')).humans).toEqual([0]);
    await told;
    const snap = await a.next('snap', (s) => s.time > 0.3);
    expect(snap.players[1]).toMatchObject({ human: false, online: false });
    // Nici nu poate da comenzi în locul AI-ului: tastele merg și sub fereastra de final.
    const before = game.sim!.players[1].reinforcements;
    game.sim!.players[1].reinforceReadyAt = 0;
    b.send({ t: 'reinforce' });
    await a.next('snap', (s) => s.time > 0.6);
    expect(game.sim!.players[1].reinforcements).toBe(before);
    // Cine se uită la rezultate nu primește stările meciului nou (ar consuma trafic degeaba).
    expect(got).not.toContain('snap');

    b.send({ t: 'rematch' });
    const late = await b.next('start');
    expect(late.you).toBe(1);
    expect(late.snap.time).toBeGreaterThan(0);
    expect(game.sim!.players[1].isHuman).toBe(true);
    await a.next('snap', (s) => s.players[1].human && s.players[1].online);
  });

  it('ends a match left only to the computers when someone asks for a rematch, but never one still being played', async () => {
    const { a, b, game } = await match();
    fall(game, 0);
    a.send({ t: 'rematch' });
    // Bogdan încă joacă: cererea Anei nu oprește nimic.
    expect((await b.next('snap', (s) => s.time > 0.3)).rematch).toBeUndefined();
    expect(game.running).toBe(true);
    // Nici cât poate reveni: i-a căzut doar conexiunea.
    b.ws.close();
    await a.next('snap', (s) => !s.players[1].online);
    a.send({ t: 'rematch' });
    await a.next('snap', (s) => s.time > 0.6);
    expect(game.running).toBe(true);

    fall(game, 1);
    await a.next('snap', (s) => s.rematch === true);
    a.send({ t: 'rematch' });
    // Din primul mesaj se vede cine a cerut revanșa: numele lui apare la ceilalți.
    const lobby = await a.next('lobby');
    expect(lobby.slots.map((s) => s && [s.name, s.connected, s.results])).toEqual([['Ana', true, false], ['Bogdan', false, true], null, null]);
    expect(game.started).toBe(false);
  });

  it('frees the seat of someone who chose to leave, and keeps the one of a lost connection for two minutes', async () => {
    const m = await match();
    const { url, a, b, room, game } = m;
    await finish(m);
    // Amândurora li s-a blocat telefonul: camera îi așteaptă.
    a.ws.terminate();
    b.ws.terminate();
    await vi.waitFor(() => expect(game.connectedCount()).toBe(0));
    await new Promise((r) => setTimeout(r, 150));
    const back = await client(url);
    back.send({ t: 'join', room, name: 'Ana', token: 'token-ana-123' });
    const lobby = await back.next('lobby');
    expect(lobby).toMatchObject({ you: 0, host: 0 });
    expect(lobby.slots.map((s) => s && [s.civ, s.connected, s.results])).toEqual([['daci', true, false], [null, false, true], null, null]);

    const gone = lobbyWhere(back, (x) => x.slots[1] === null);
    game.slots[1]!.droppedAt! -= 2 * 60_000;
    await gone;
    // Cine iese singur din cameră nu lasă nimic în urmă.
    back.send({ t: 'leave' });
    await vi.waitFor(() => expect(rooms.rooms.size).toBe(0));
  });

  it('does not wait for someone who left the match from the menu', async () => {
    const { a, b, game } = await match();
    b.send({ t: 'leave' });
    await a.next('snap', (s) => !s.players[1].online);
    const over = lobbyWhere(a, (x) => x.slots[1] === null && !!x.slots[0]?.results);
    game.sim!.winner = 0;
    await over;
  });
});
