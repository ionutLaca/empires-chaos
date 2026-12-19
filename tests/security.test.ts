// Teste de securitate pentru server: trimit exact ce ar trimite cineva rău-intenționat
// (linkuri stricate, mesaje falsificate, prea multe conexiuni) și verifică că serverul rămâne în picioare.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createGameServer, type GameServer } from '../server/app';
import { RoomServer, type RoomLimits } from '../server/rooms';
import { CLOSE_BUSY, CLOSE_FLOOD, CLOSE_ROOM_ERROR, MP_PATH, readServerMsg, type ServerMsg } from '../src/net/protocol';

let server: GameServer | null = null;
let tmp = '';
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  if (server) {
    server.rooms.close();
    await new Promise((r) => server!.http.close(r));
    server = null;
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

/** Pornește serverul adevărat (cu un dist/ de test) și întoarce portul. */
async function start(limits: Partial<RoomLimits> = {}): Promise<number> {
  tmp = mkdtempSync(join(tmpdir(), 'ec-sec-'));
  mkdirSync(join(tmp, 'dist'));
  writeFileSync(join(tmp, 'dist', 'index.html'), '<!doctype html><title>game</title>');
  // Un dosar vecin cu un nume care începe la fel: nu trebuie să poată fi citit prin server.
  mkdirSync(join(tmp, 'dist-secret'));
  writeFileSync(join(tmp, 'dist-secret', 'secret.txt'), 'SECRET');
  server = createGameServer({ dist: join(tmp, 'dist'), rooms: new RoomServer(limits) });
  await new Promise<void>((r) => server!.http.listen(0, '127.0.0.1', r));
  return (server.http.address() as AddressInfo).port;
}

/** O cerere HTTP „de mână”: calea pleacă exact cum o scriem (fără curățarea făcută de fetch). */
function get(port: number, path: string, method = 'GET'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const alive = async (port: number) => (await get(port, '/health')).body.startsWith('ok');

interface TestClient {
  ws: WebSocket;
  inbox: ServerMsg[];
  send: (m: unknown) => void;
  next: (t: string) => Promise<ServerMsg>;
  closed: Promise<{ code: number; reason: string }>;
}

/** Un client WebSocket; `headers` simulează alt site (Origin) sau altă adresă IP (X-Forwarded-For). */
async function client(port: number, headers: Record<string, string> = {}): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${MP_PATH}`, { headers });
  sockets.push(ws);
  const inbox: ServerMsg[] = [];
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
  ws.on('message', (d, binary) => inbox.push(readServerMsg(binary ? (d as Buffer) : d.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return {
    ws,
    inbox,
    closed,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    next: (t) =>
      new Promise((resolve, reject) => {
        const seen = inbox.length;
        const timer = setInterval(() => {
          const m = inbox.slice(seen).find((x) => x.t === t);
          if (m) {
            clearInterval(timer);
            resolve(m);
          }
        }, 10);
        setTimeout(() => {
          clearInterval(timer);
          reject(new Error(`timeout waiting for ${t}`));
        }, 6000);
      }),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('server security', { timeout: 20_000 }, () => {
  it('a broken link gets 400 instead of stopping the whole server', async () => {
    const port = await start();
    expect((await get(port, '/%E0%A4%A')).status).toBe(400);
    expect((await get(port, '/%00')).status).toBe(400);
    expect(await alive(port)).toBe(true);
  });

  it('serves only files from dist/, never from a neighbouring folder', async () => {
    const port = await start();
    for (const path of ['/../dist-secret/secret.txt', '/%2e%2e/dist-secret/secret.txt', '/..%2fdist-secret%2fsecret.txt']) {
      const res = await get(port, path);
      expect(res.body).not.toContain('SECRET');
    }
    expect((await get(port, '/', 'POST')).status).toBe(405);
  });

  it('sends the security headers on every page', async () => {
    const port = await start();
    const res = await get(port, '/');
    expect(res.status).toBe(200);
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain(`ws://127.0.0.1:${port}`);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('ignores forged messages (made-up civilizations and upgrades, bad lanes, junk) and keeps running', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await a.next('lobby');
    // Nume pe care orice obiect JavaScript le „are”: înainte treceau de verificare și opreau serverul.
    for (const civ of ['constructor', '__proto__', 'toString', 'atlanti', 42, { x: 1 }]) a.send({ t: 'civ', civ });
    a.send('not json');
    a.send('null');
    a.send('[1,2,3]');
    a.send({ t: 42 });
    a.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    await sleep(200);
    const lobby = a.inbox.filter((m) => m.t === 'lobby').at(-1) as Extract<ServerMsg, { t: 'lobby' }>;
    expect(lobby.slots[0]?.civ).toBeNull();

    a.send({ t: 'start' });
    const started = (await a.next('start')) as Extract<ServerMsg, { t: 'start' }>;
    expect(started.civs.every((c) => ['romani', 'daci', 'egipteni', 'vikingi'].includes(c))).toBe(true);
    for (const id of ['toString', '__proto__', 'constructor', 'hasOwnProperty', null, 7]) a.send({ t: 'buy', id });
    for (const lane of [99, -1, 1.5, '2', null]) a.send({ t: 'hero', lane });
    a.send({ t: 'formation', pick: '__proto__' });
    await sleep(500);

    // Meciul merge mai departe, iar serverul primește în continuare jucători noi.
    const before = a.inbox.filter((m) => m.t === 'snap').length;
    await sleep(400);
    expect(a.inbox.filter((m) => m.t === 'snap').length).toBeGreaterThan(before);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    expect(await alive(port)).toBe(true);
    const b = await client(port);
    b.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await b.next('lobby');
  });

  it('cleans invisible and direction-flipping characters out of player names', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: '\u202eAna\u200b<b>\u0000', token: 'token-ana-123' });
    const lobby = (await a.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>;
    expect(lobby.slots[0]?.name).toBe('Anab');
  });

  it('a crash inside one match closes only that room, the others keep playing', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const roomA = ((await a.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>).room;
    a.send({ t: 'start' });
    await a.next('start');
    const b = await client(port);
    b.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await b.next('lobby');
    b.send({ t: 'start' });
    await b.next('start');

    // O greșeală în simularea camerei lui A (simulată aici).
    server!.rooms.rooms.get(roomA)!.sim!.step = () => {
      throw new Error('bug in the simulation');
    };
    const closed = await a.closed;
    expect(closed.code).toBe(CLOSE_ROOM_ERROR);
    expect(closed.reason).toMatch(/error/);
    expect(server!.rooms.rooms.has(roomA)).toBe(false);

    const before = b.inbox.length;
    await sleep(400);
    expect(b.inbox.length).toBeGreaterThan(before);
    expect(await alive(port)).toBe(true);
  });

  it('accepts browsers only from this server, localhost and the allowed sites (GitHub Pages)', async () => {
    const port = await start({ allowedOrigins: ['https://game.example'] });
    await expect(client(port, { Origin: 'https://evil.example' })).rejects.toThrow(/403/);
    await expect(client(port, { Origin: 'null' })).rejects.toThrow(/403/);
    await client(port, { Origin: `http://127.0.0.1:${port}` });
    await client(port, { Origin: 'http://localhost:5173' });
    await client(port, { Origin: 'https://game.example' });
  });

  it('limits connections from one address and in total', async () => {
    const port = await start({ maxConnectionsPerIp: 3, maxConnections: 5 });
    const ip1 = { 'X-Forwarded-For': '203.0.113.1' };
    for (let i = 0; i < 3; i++) await client(port, ip1);
    const extra = await client(port, ip1);
    const closed = await extra.closed;
    expect(closed.code).toBe(CLOSE_BUSY);
    expect(closed.reason).toMatch(/Too many connections/);
    await sleep(100);

    // Altă adresă are locurile ei, până la limita totală.
    await client(port, { 'X-Forwarded-For': '203.0.113.2' });
    await client(port, { 'X-Forwarded-For': '203.0.113.3' });
    const over = await client(port, { 'X-Forwarded-For': '203.0.113.4' });
    expect((await over.closed).code).toBe(CLOSE_BUSY);

    // Când cineva pleacă, locul se eliberează.
    sockets[0].close();
    await sleep(200);
    await client(port, { 'X-Forwarded-For': '203.0.113.4' });
  });

  it('limits the rooms one address can open, and the rooms in total', async () => {
    const port = await start({ maxRoomsPerIp: 2, maxRooms: 3 });
    const ip1 = { 'X-Forwarded-For': '203.0.113.1' };
    for (let i = 0; i < 2; i++) {
      const c = await client(port, ip1);
      c.send({ t: 'create', name: `P${i}`, token: `token-player-${i}` });
      await c.next('lobby');
    }
    const third = await client(port, ip1);
    third.send({ t: 'create', name: 'P2', token: 'token-player-2' });
    expect(((await third.next('error')) as Extract<ServerMsg, { t: 'error' }>).message).toMatch(/too many open rooms/);

    const other = await client(port, { 'X-Forwarded-For': '203.0.113.2' });
    other.send({ t: 'create', name: 'Q', token: 'token-other-1' });
    await other.next('lobby');
    const full = await client(port, { 'X-Forwarded-For': '203.0.113.3' });
    full.send({ t: 'create', name: 'R', token: 'token-full-1' });
    expect(((await full.next('error')) as Extract<ServerMsg, { t: 'error' }>).message).toMatch(/server is full/);
  });

  it('cuts off a client that floods the server with messages', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await a.next('lobby');
    for (let i = 0; i < 500; i++) a.send({ t: 'civ', civ: 'daci' });
    const closed = await a.closed;
    expect(closed.code).toBe(CLOSE_FLOOD);
    expect(await alive(port)).toBe(true);
  });
});
