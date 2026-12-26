// Testează serverul de camere cu clienți WebSocket adevărați (fără browser).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { RoomServer } from '../server/rooms';
import { BARRACKS } from '../src/game/config';
import { heroXpToNext } from '../src/game/heroes';
import { MP_PATH, readServerMsg, type ClientMsg, type ServerMsg } from '../src/net/protocol';

let http: Server;
let rooms: RoomServer;
const sockets: WebSocket[] = [];

async function startServer(): Promise<string> {
  http = createServer();
  rooms = new RoomServer();
  rooms.attach(http);
  await new Promise<void>((r) => http.listen(0, r));
  return `ws://127.0.0.1:${(http.address() as AddressInfo).port}${MP_PATH}`;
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

    // Locurile 2 și 3 sunt ale calculatorului: cumpără singure upgrade-uri, starea vine de ~15 ori pe secundă.
    const snap = await a.next('snap', (m) => m.wave > 0);
    expect(snap.players.map((p) => p.human)).toEqual([true, true, false, false]);
    expect(snap.units.length).toBeGreaterThan(0);

    // Un al cincilea jucător nu mai poate intra după start.
    const c = await client(url);
    c.send({ t: 'join', room: lobbyA.room, name: 'Cezar', token: 'token-cezar-1' });
    expect((await c.next('error')).message).toMatch(/already started/);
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
    a.send({ t: 'hero', lane: 2 });
    const snap = await a.next('snap', (m) => m.events.some((e) => e.type === 'hero'));
    expect(snap.events).toContainEqual({ type: 'hero', slot: 0, lane: 2 });
    expect(snap.players[0].heroes).toBe(1);
    // Așteptarea pornește abia când moare eroul; nivelul ajunge și el la clienți.
    expect(snap.players[0].hero).toBeLessThanOrEqual(snap.time);
    expect(snap.players[0].heroLevel).toBe(1);
    expect(sim.heroOf(0)?.targetBase).toBe(2);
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
    Object.assign(sim.players[0].barracks[i], { hp: 0, alive: false });
    const down = await b.next('snap', (m) => m.players[0].barracks[i][2] === 0);
    expect(down.players[0].barracks[i][0]).toBe(0);

    // Un culoar greșit nu reclădește nimic; al ei, da, cu aurul celui care a cerut.
    a.send({ t: 'rebuild', lane: 9 });
    a.send({ t: 'rebuild', lane: 2 });
    const up = await b.next('snap', (m) => m.events.some((e) => e.type === 'barracksRebuilt'));
    expect(up.events).toContainEqual({ type: 'barracksRebuilt', slot: 0, lane: 2 });
    expect(up.players[0].barracks[i].slice(0, 3)).toEqual([BARRACKS.hp, BARRACKS.hp, 1]);
    expect(sim.players[0].gold).toBeLessThan(1000 - BARRACKS.rebuildCost + 50);
  });

  it('sends hero experience in whole points, so a level never looks reached before it is', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await a.next('lobby');
    a.send({ t: 'start' });
    await a.next('start');

    // Uciderile armatei aduc fracțiuni de punct: cu 29,95 din 30, jucătorul vede încă 29, nu 30.
    rooms.rooms.get(room)!.sim!.players[0].heroXp = heroXpToNext(1) - 0.05;
    const snap = await a.next('snap', (m) => m.players[0].heroXp > 0);
    expect(snap.players[0].heroXp).toBe(heroXpToNext(1) - 1);
  });

  it('rejects unknown room codes', async () => {
    const url = await startServer();
    const a = await client(url);
    a.send({ t: 'join', room: '00000000-0000-4000-8000-000000000000', name: 'X', token: 'token-x-12345' });
    expect((await a.next('error')).message).toMatch(/No room/);
  });
});
