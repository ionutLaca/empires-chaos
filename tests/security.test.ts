// Teste de securitate pentru server: trimit exact ce ar trimite cineva rău-intenționat
// (linkuri stricate, mesaje falsificate, prea multe conexiuni) și verifică că serverul rămâne în picioare.
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { PAGES_URL, createGameServer, type GameServer } from '../server/app';
import { compressedCacheSize, pickEncoding, precompress } from '../server/compress';
import { LoadMeter, gamesFor } from '../server/load';
import { MAX_UNSENT_BYTES, RoomServer, type RoomLimits } from '../server/rooms';
import { CLOSE_BUSY, CLOSE_FLOOD, CLOSE_ROOM_ERROR, MP_PATH, MP_VERSION, readServerMsg, type ServerMsg } from '../src/net/protocol';

let server: GameServer | null = null;
let tmp = '';
const sockets: WebSocket[] = [];
/** Conexiunile deschise „de mână”, fără biblioteca `ws`. */
const rawSockets: Socket[] = [];

afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  for (const s of rawSockets) s.destroy();
  rawSockets.length = 0;
  if (server) {
    server.rooms.close();
    await new Promise((r) => server!.http.close(r));
    server = null;
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

/** Pornește serverul adevărat (cu un dist/ de test) și întoarce portul. */
async function start(limits: Partial<RoomLimits> = {}, site?: string): Promise<number> {
  tmp = mkdtempSync(join(tmpdir(), 'ec-sec-'));
  mkdirSync(join(tmp, 'dist'));
  writeFileSync(join(tmp, 'dist', 'index.html'), '<!doctype html><title>game</title>');
  // Un dosar vecin cu un nume care începe la fel: nu trebuie să poată fi citit prin server.
  mkdirSync(join(tmp, 'dist-secret'));
  writeFileSync(join(tmp, 'dist-secret', 'secret.txt'), 'SECRET');
  server = createGameServer({ dist: join(tmp, 'dist'), rooms: new RoomServer(limits), site });
  await new Promise<void>((r) => server!.http.listen(0, '127.0.0.1', r));
  return (server.http.address() as AddressInfo).port;
}

/** O cerere HTTP „de mână”: calea pleacă exact cum o scriem (fără curățarea făcută de fetch). */
function get(
  port: number,
  path: string,
  method = 'GET',
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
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
  const ws = new WebSocket(`ws://127.0.0.1:${port}${MP_PATH}${MP_VERSION}`, { headers });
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

  it('sends the whole page to GitHub Pages when it runs on Render: every file there costs monthly traffic', async () => {
    const port = await start({}, PAGES_URL);
    const at = async (path: string) => {
      const res = await get(port, path);
      expect(res.status, path).toBe(302);
      expect(res.body, path).toBe('');
      return String(res.headers.location);
    };
    expect(await at('/')).toBe('https://ionutlaca.github.io/empires-chaos/');
    // Linkul către o cameră merge mai departe cu tot cu codul ei.
    expect(await at('/?room=6f1c')).toBe('https://ionutlaca.github.io/empires-chaos/?room=6f1c');
    // Și când o rețea socială i-a adăugat parametrul ei lung.
    const room = '3b241101-e2bb-4255-8caf-4136c566a962';
    expect(await at(`/?fbclid=${'x'.repeat(200)}&room=${room}`)).toBe(`https://ionutlaca.github.io/empires-chaos/?room=${room}`);
    expect(await at('/assets/index-D2Cva5il.js')).toBe('https://ionutlaca.github.io/empires-chaos/assets/index-D2Cva5il.js');
    expect(await at('/assets//romani-D2Cva5il.pack')).toBe('https://ionutlaca.github.io/empires-chaos/assets/romani-D2Cva5il.pack');
    // Nimeni nu poate folosi linkul nostru ca să trimită pe cineva pe alt site.
    for (const path of ['//evil.example/a', '///evil.example', '/\\evil.example', '/%2f%2fevil.example', '/../../evil', '/@evil.example', '/a%0d%0ab']) {
      expect(await at(path), path).toMatch(/^https:\/\/ionutlaca\.github\.io\/empires-chaos\//);
    }
    for (const path of ['/%252e%252e/%252e%252e/other', '/..%5c..%5cother']) {
      expect(new URL(await at(path)).pathname, path).toBe('/empires-chaos/');
    }
    // Ce ține de multiplayer rămâne aici.
    const health = await get(port, '/health');
    expect(health.status).toBe(200);
    expect(health.headers['access-control-allow-origin']).toBe('*');
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await a.next('lobby');
  });

  it('keeps the way to GitHub Pages short, and lets the browser remember it', async () => {
    const port = await start({}, PAGES_URL);
    // Altfel, o cerere lungă ar primi înapoi un răspuns de trei ori mai lung, din același trafic.
    for (const path of ['/' + '<'.repeat(10_000), '/?room=' + '"'.repeat(10_000), '/' + 'a'.repeat(10_000)]) {
      expect((await get(port, path)).headers.location, path.slice(0, 5)).toBe(PAGES_URL);
    }
    // Cine are adresa veche salvată nu mai așteaptă de fiecare dată să se trezească serverul.
    expect((await get(port, '/')).headers['cache-control']).toBe('public, max-age=86400');
  });

  it('serves a service worker that removes the game kept by older visits to the Render address, instead of redirecting it', async () => {
    const port = await start({}, PAGES_URL);
    // Un service worker redirecționat e refuzat de browser: cel vechi ar rămâne pentru totdeauna, cu jocul vechi.
    const sw = await get(port, '/sw.js');
    expect(sw.status).toBe(200);
    expect(String(sw.headers['content-type'])).toMatch(/javascript/);
    expect(sw.headers['cache-control']).toBe('no-cache');
    expect(sw.body).toMatch(/unregister/);
  });

  it('serves the 3D models itself everywhere else', async () => {
    const port = await start();
    const res = await get(port, '/assets/romani-D2Cva5il.pack');
    expect(res.status).toBe(200);
    expect(String(res.headers['content-security-policy'])).not.toContain('github.io');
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
    for (const lane of [99, -1, 1.5, '2', null]) a.send({ t: 'hero', lane, hero: 0 });
    // Un erou care nu există (al treilea, un text, un obiect) nu se cumpără și nu oprește meciul.
    for (const hero of [2, -1, 0.5, '1', null, '__proto__', { length: 1 }]) a.send({ t: 'hero', lane: 1, hero });
    a.send({ t: 'formation', pick: '__proto__' });
    await sleep(500);

    // Meciul merge mai departe, iar serverul primește în continuare jucători noi.
    const before = a.inbox.filter((m) => m.t === 'snap').length;
    await sleep(400);
    expect(a.inbox.filter((m) => m.t === 'snap').length).toBeGreaterThan(before);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    expect(await alive(port)).toBe(true);
    const b = await client(port, { 'X-Forwarded-For': '203.0.113.2' });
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
    const b = await client(port, { 'X-Forwarded-For': '203.0.113.2' });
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

  it('a refused connection that breaks off right away does not stop the server', async () => {
    const port = await start();
    const upgrade = `GET ${MP_PATH} HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`;
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((done) => {
        const s = connect(port, '127.0.0.1', () => s.write(upgrade, () => setImmediate(() => s.resetAndDestroy())));
        s.on('error', () => {});
        s.on('close', () => done());
      });
    }
    await sleep(100);
    expect(await alive(port)).toBe(true);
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

  it('a message that is too long closes only the connection it came from, never the whole server', async () => {
    const port = await start();
    const ana = await client(port);
    ana.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await ana.next('lobby');
    const tooLong = 'x'.repeat(5000);
    const rude = await client(port);
    rude.send(tooLong);
    expect((await rude.closed).code).toBe(1009);
    // La fel și pe o conexiune pe care serverul tocmai o închide (o pagină veche).
    const old = new WebSocket(`ws://127.0.0.1:${port}${MP_PATH}`);
    sockets.push(old);
    old.on('error', () => {});
    old.on('open', () => old.send(tooLong));
    await new Promise((r) => old.on('close', r));
    await sleep(100);
    expect(await alive(port)).toBe(true);
    ana.send({ t: 'civ', civ: 'daci' });
    await ana.next('lobby');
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

describe('the address of a player on Render', { timeout: 20_000 }, () => {
  afterEach(() => vi.unstubAllEnvs());

  it('comes from Cloudflare, in front of Render, not from a header that anybody can write', async () => {
    vi.stubEnv('RENDER', 'true');
    const port = await start({ maxConnectionsPerIp: 2 });
    const from = (forged: string, real: string) => ({ 'X-Forwarded-For': `${forged}, ${real}`, 'CF-Connecting-IP': real });
    await client(port, from('198.51.100.1', '203.0.113.1'));
    await client(port, from('198.51.100.2', '203.0.113.1'));
    const third = await client(port, from('198.51.100.3', '203.0.113.1'));
    expect((await third.closed).reason).toMatch(/Too many connections/);
    await client(port, from('198.51.100.1', '203.0.113.2'));
  });

  it('is not read from that header anywhere else, where anybody could write it too', async () => {
    const port = await start({ maxConnectionsPerIp: 1 });
    await client(port, { 'CF-Connecting-IP': '203.0.113.1' });
    const second = await client(port, { 'CF-Connecting-IP': '203.0.113.2' });
    expect((await second.closed).reason).toMatch(/Too many connections/);
  });
});

describe('one person cannot stop multiplayer for everybody', { timeout: 20_000 }, () => {
  const errorOf = async (c: TestClient) => ((await c.next('error')) as Extract<ServerMsg, { t: 'error' }>).message;
  const lobbyOf = async (c: TestClient) => (await c.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>;
  const from = (ip: string) => ({ 'X-Forwarded-For': ip });

  /** O cerere Upgrade „de mână”. Spune ce a primit și dacă serverul a închis conexiunea. */
  async function upgrade(port: number, path: string, ip = '203.0.113.9') {
    const socket = connect(port, '127.0.0.1');
    rawSockets.push(socket);
    const seen = { socket, text: '', closed: false };
    socket.on('error', () => {});
    socket.on('data', (d) => (seen.text += d.toString('latin1')));
    socket.on('end', () => (seen.closed = true));
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: ${ip}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    );
    await sleep(60);
    return seen;
  }

  it('answers an Upgrade request on any other path and closes it, instead of keeping it open forever', async () => {
    const port = await start();
    const other = await upgrade(port, '/something-else');
    expect(other.text).toMatch(/^HTTP\/1\.1 404 /);
    expect(other.closed).toBe(true);
  });

  it('an Upgrade request on another path that breaks off does not stop the server', async () => {
    const port = await start();
    const errors: Error[] = [];
    const crash = (err: Error) => errors.push(err);
    process.prependListener('uncaughtException', crash);
    try {
      for (let i = 0; i < 5; i++) {
        await new Promise<void>((done) => {
          const s = connect(port, '127.0.0.1', () => {
            s.write('GET /x HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n', () => setTimeout(() => s.resetAndDestroy(), i * 10));
          });
          s.on('error', () => {});
          s.on('close', () => done());
        });
      }
      await sleep(100);
    } finally {
      process.off('uncaughtException', crash);
    }
    expect(errors).toEqual([]);
    expect(await alive(port)).toBe(true);
  });

  it('gives a connection one place in a room, and the room disappears when it leaves', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await lobbyOf(a);
    for (let i = 0; i < 3; i++) a.send({ t: 'join', room, name: 'Ghost', token: `token-ghost-${i}` });
    await sleep(150);
    expect(server!.rooms.rooms.get(room)!.connectedCount()).toBe(1);

    // Nici în timpul meciului un „join” repetat nu mai trimite o dată tot meciul.
    a.send({ t: 'start' });
    await a.next('start');
    for (let i = 0; i < 3; i++) a.send({ t: 'join', room, name: 'Ana', token: 'token-ana-123' });
    await sleep(150);
    expect(a.inbox.filter((m) => m.t === 'start')).toHaveLength(1);

    a.ws.close();
    await a.closed;
    await sleep(100);
    expect(server!.rooms.rooms.get(room)!.connectedCount()).toBe(0);
  });

  it('chooses a formation for a player who does not, so the others can play on', async () => {
    const port = await start({ formationSeconds: 1 });
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await lobbyOf(a);
    const b = await client(port);
    b.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(b);
    a.send({ t: 'start' });
    await a.next('start');
    const sim = server!.rooms.rooms.get(room)!.sim!;
    sim.debugFormations();
    a.send({ t: 'formation', pick: 'shieldWall' });
    await sleep(400);
    // Cât se așteaptă, toți văd câte secunde mai sunt.
    const waiting = a.inbox.filter((m) => m.t === 'snap').at(-1) as Extract<ServerMsg, { t: 'snap' }>;
    expect(waiting.choice).toMatchObject({ left: 1 });
    expect(waiting.choice!.picks.slice(0, 2)).toEqual(['shieldWall', null]);

    await sleep(900);
    expect(sim.formationChoice).toBeNull();
    expect(sim.players[0].formation).toBe('shieldWall');
    const after = a.inbox.filter((m) => m.t === 'snap').at(-1) as Extract<ServerMsg, { t: 'snap' }>;
    expect(after.time).toBeGreaterThan(waiting.time);
  });

  it('runs one game at a time for one address, so nobody takes all the places', async () => {
    const port = await start({ maxGames: 5 });
    const [a, b] = [await client(port, from('203.0.113.1')), await client(port, from('203.0.113.1'))];
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const roomA = (await lobbyOf(a)).room;
    b.send({ t: 'create', name: 'Ana 2', token: 'token-ana-456' });
    await lobbyOf(b);
    a.send({ t: 'start' });
    await a.next('start');

    b.send({ t: 'start' });
    expect(await errorOf(b)).toMatch(/one per network/);
    // O cameră nouă ar fi degeaba: spunem de acum, nu abia la Start.
    const c = await client(port, from('203.0.113.1'));
    c.send({ t: 'create', name: 'Ana 3', token: 'token-ana-789' });
    expect(await errorOf(c)).toMatch(/one per network/);
    // Altă adresă poate juca.
    const other = await client(port, from('203.0.113.2'));
    other.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(other);
    other.send({ t: 'start' });
    await other.next('start');

    // Anei îi cade conexiunea: altcineva din casă nu-i șterge meciul, iar ea se poate întoarce în el.
    a.ws.terminate();
    await sleep(100);
    b.send({ t: 'start' });
    expect(await errorOf(b)).toMatch(/one per network/);
    const back = await client(port, from('203.0.113.1'));
    back.send({ t: 'join', room: roomA, name: 'Ana', token: 'token-ana-123' });
    await back.next('start');
  });

  it('a host who leaves friends from elsewhere to finish the game can start another one', async () => {
    const port = await start({ maxGames: 5 });
    const a = await client(port, from('203.0.113.1'));
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await lobbyOf(a);
    const friend = await client(port, from('203.0.113.2'));
    friend.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(friend);
    a.send({ t: 'start' });
    await a.next('start');
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await lobbyOf(a);
    a.send({ t: 'start' });
    await a.next('start');
    // Prietenul joacă mai departe.
    expect(server!.rooms.rooms.get(room)!.connectedCount()).toBe(1);
    expect(server!.rooms.gamesRunning()).toBe(2);
  });

  it('lets a player leave their own game for a new one right away, even when the server is full', async () => {
    const port = await start({ maxGames: 2 });
    const other = await client(port, from('203.0.113.2'));
    other.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(other);
    other.send({ t: 'start' });
    await other.next('start');
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const first = (await lobbyOf(a)).room;
    a.send({ t: 'start' });
    await a.next('start');

    // Direct din meci, apoi după ce a ieșit din el.
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await lobbyOf(a);
    // Cât serverul o refuză, meciul ei vechi rămâne: se poate întoarce în el.
    server!.rooms.load.overloaded = () => true;
    a.send({ t: 'start' });
    expect(await errorOf(a)).toMatch(/server is busy/);
    expect(server!.rooms.rooms.has(first)).toBe(true);
    server!.rooms.load.overloaded = () => false;
    a.send({ t: 'start' });
    await a.next('start');
    expect(server!.rooms.rooms.has(first)).toBe(false);
    a.send({ t: 'leave' });
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await lobbyOf(a);
    a.send({ t: 'start' });
    await a.next('start');
    expect(server!.rooms.gamesRunning()).toBe(2);
  });

  it('refused connections that never hang up do not take the places of other players', async () => {
    const port = await start({ maxConnections: 4, maxConnectionsPerIp: 3 });
    // O pagină veche e refuzată cu un motiv, dar clientul acesta nu închide niciodată.
    const refused = [];
    for (let i = 0; i < 6; i++) refused.push(await upgrade(port, `${MP_PATH}?v=old`));
    expect(refused.every((r) => r.text.startsWith('HTTP/1.1 101'))).toBe(true);
    const a = await client(port, from('203.0.113.1'));
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await lobbyOf(a);

    // De la aceeași adresă, peste dublul limitei nu mai deschidem deloc conexiunea.
    const more = await upgrade(port, `${MP_PATH}?v=old`);
    expect(more.text).toMatch(/^HTTP\/1\.1 429 /);
    expect(more.closed).toBe(true);
    for (const r of refused) r.socket.destroy();
    await sleep(100);
    const again = await upgrade(port, `${MP_PATH}?v=old`);
    expect(again.text).toMatch(/^HTTP\/1\.1 101 /);
    again.socket.destroy();
  });

  it('drops a player who stopped reading, before the unsent messages fill the memory', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await lobbyOf(a);
    const b = await client(port);
    b.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(b);
    const r = server!.rooms.rooms.get(room)!;
    // Ca și cum browserul n-ar mai citi de mult: atâția octeți așteaptă să plece spre el.
    const stuck = (slot: number) => Object.defineProperty(r.slots[slot]!.socket!, 'bufferedAmount', { value: MAX_UNSENT_BYTES + 1 });

    // În lobby...
    stuck(1);
    a.send({ t: 'civ', civ: 'daci' });
    await b.closed;
    await sleep(50);
    expect(r.connectedCount()).toBe(1);
    // ...și în meci, unde până revine joacă AI-ul.
    a.send({ t: 'start' });
    await a.next('start');
    stuck(0);
    await a.closed;
    await sleep(50);
    expect(r.connectedCount()).toBe(0);
    expect(r.sim!.players[0].isHuman).toBe(false);
  });

  it('cuts off a client that floods the server with pings, which the browser never sends', async () => {
    const port = await start();
    for (const flood of ['ping', 'pong'] as const) {
      const a = await client(port);
      // Pe rând, câte puține: dacă vin toate deodată, le oprește chiar biblioteca `ws`.
      for (let i = 0; i < 6; i++) {
        for (let k = 0; k < 25; k++) a.ws[flood]();
        await sleep(20);
      }
      expect((await a.closed).code).toBe(CLOSE_FLOOD);
    }
  });

  it('slows down an address that keeps entering rooms, because each time gets the whole match again', async () => {
    const port = await start({ entersPerMinute: 3 });
    // Și cu câte o conexiune nouă de fiecare dată.
    for (let i = 0; i < 3; i++) {
      const a = await client(port);
      a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
      await lobbyOf(a);
      a.ws.close();
      await a.closed;
    }
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    expect(await errorOf(a)).toMatch(/too quickly/);
    const other = await client(port, from('203.0.113.2'));
    other.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(other);
  });
});

describe('what a changed browser can read about the other players', { timeout: 20_000 }, () => {
  it('does not get the recharge times and hero experience of the other players, nor the formation they chose while others still choose', async () => {
    const port = await start();
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = (await a.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>;
    const b = await client(port);
    b.send({ t: 'join', room, name: 'Bogdan', token: 'token-bogdan-1' });
    await b.next('lobby');
    a.send({ t: 'start' });
    const first = (await b.next('start')) as Extract<ServerMsg, { t: 'start' }>;
    const sim = server!.rooms.rooms.get(room)!.sim!;
    sim.debugFormations();
    a.send({ t: 'formation', pick: 'shieldWall' });
    await sleep(400);
    const last = (c: TestClient) => c.inbox.filter((m) => m.t === 'snap').at(-1) as Extract<ServerMsg, { t: 'snap' }>;

    // Ana și cele două calculatoare au ales, Bogdan nu: el vede doar că sunt gata, ca pe ecran.
    expect(sim.formationChoice!.picks[0]).toBe('shieldWall');
    expect(last(b).choice!.picks).toEqual(['hidden', null, 'hidden', 'hidden']);
    expect(last(a).choice!.picks).toEqual(['shieldWall', null, 'hidden', 'hidden']);

    for (const snap of [first.snap, last(b)]) {
      // Așteptarea și experiența fiecăruia dintre cei doi eroi, lângă reîncărcările abilităților.
      const secrets = snap.players.map((p) => [p.wrath, p.reinfReady, ...p.heroes.flatMap((h) => [h.ready, h.xp])].map((x) => typeof x));
      const [none, own] = [Array(6).fill('undefined'), Array(6).fill('number')];
      expect(secrets).toEqual([none, own, none, none]);
    }

    // După ce au ales toți, alegerile se văd, ca în jurnal.
    b.send({ t: 'formation', pick: 'wedge' });
    await sleep(400);
    const chosen = b.inbox.flatMap((m) => (m.t === 'snap' ? m.events : [])).find((e) => e.type === 'formationsChosen')!;
    expect(chosen.picks.slice(0, 2)).toEqual(['shieldWall', 'wedge']);
  });
});

describe('server load', { timeout: 20_000 }, () => {
  const errorOf = async (c: TestClient) => ((await c.next('error')) as Extract<ServerMsg, { t: 'error' }>).message;
  const lobbyOf = async (c: TestClient) => (await c.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>;

  it('serves the files compressed at build time and never makes the running games wait for compression', async () => {
    const port = await start();
    const dist = join(tmp, 'dist');
    mkdirSync(join(dist, 'assets'));
    const code = 'function game(){return 42}\n'.repeat(400);
    writeFileSync(join(dist, 'assets', 'game-abc123.js'), code);
    expect(precompress(dist)).toBe(1); // index.html e prea mic ca să merite
    const br = await get(port, '/assets/game-abc123.js', 'GET', { 'accept-encoding': 'gzip, deflate, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(Number(br.headers['content-length'])).toBe(statSync(join(dist, 'assets', 'game-abc123.js.br')).size);
    expect(br.headers['cache-control']).toMatch(/immutable/);
    const gz = await get(port, '/assets/game-abc123.js', 'GET', { 'accept-encoding': 'gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');

    // Un fișier fără variantă comprimată la build: prima dată pleacă așa cum e, între timp se comprimă în fundal.
    writeFileSync(join(dist, 'assets', 'late-def456.js'), code);
    const first = await get(port, '/assets/late-def456.js', 'GET', { 'accept-encoding': 'br' });
    expect(first.headers['content-encoding']).toBeUndefined();
    expect(first.body).toBe(code);
    await sleep(300);
    const later = await get(port, '/assets/late-def456.js', 'GET', { 'accept-encoding': 'br' });
    expect(later.headers['content-encoding']).toBe('br');

    // Pagina principală se verifică la fiecare vizită, dar se descarcă din nou doar dacă s-a schimbat.
    const page = await get(port, '/');
    expect(page.headers['content-encoding']).toBeUndefined();
    const again = await get(port, '/', 'GET', { 'if-none-match': String(page.headers.etag) });
    expect(again.status).toBe(304);
  });

  it('runs at most maxGames games; the others wait, players can always return to a running game', async () => {
    const port = await start({ maxGames: 1 });
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const roomA = ((await a.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>).room;
    const b = await client(port);
    b.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await b.next('lobby');

    a.send({ t: 'start' });
    await a.next('start');
    expect(await alive(port)).toBe(true);
    expect((await get(port, '/health')).body).toMatch(/1\/1 games/);

    // A doua cameră nu mai poate porni (rămâne în lobby), iar camere noi nu se mai deschid.
    b.send({ t: 'start' });
    expect(await errorOf(b)).toMatch(/server is busy/);
    expect(b.inbox.some((m) => m.t === 'start')).toBe(false);
    const c = await client(port);
    c.send({ t: 'create', name: 'Cris', token: 'token-cris-12' });
    expect(await errorOf(c)).toMatch(/server is busy/);

    // Ana își pierde conexiunea și revine: intră înapoi în meciul ei, chiar dacă serverul e plin.
    a.ws.terminate();
    await sleep(100);
    const back = await client(port);
    back.send({ t: 'join', room: roomA, name: 'Ana', token: 'token-ana-123' });
    await back.next('start');

    // Când meciul se termină, locul se eliberează și a doua cameră poate porni.
    server!.rooms.rooms.get(roomA)!.sim!.winner = 0;
    b.send({ t: 'start' });
    await b.next('start');
  });

  it('refuses a rematch while the server is busy, but keeps the room, and repeated requests change nothing', async () => {
    const port = await start({ maxGames: 1, maxGamesPerIp: 1 });
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const { room } = await lobbyOf(a);
    const b = await client(port);
    b.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    await lobbyOf(b);
    a.send({ t: 'start' });
    await a.next('start');
    // În mijlocul meciului, „rematch” nu oprește și nu repornește nimic, oricât ar fi trimis.
    const r = server!.rooms.rooms.get(room)!;
    const sim = r.sim!;
    for (let i = 0; i < 10; i++) a.send({ t: 'rematch' });
    await sleep(100);
    expect(r.sim).toBe(sim);
    expect(a.inbox.filter((m) => m.t === 'start')).toHaveLength(1);

    // Meciul Anei se termină și pornește al lui Bogdan, pe singurul loc al serverului.
    sim.winner = 0;
    await vi.waitFor(() => expect(r.started).toBe(false));
    // De pe ecranul de final nu se poate porni nimic: meciul ar rula fără niciun om în el.
    a.send({ t: 'start' });
    await sleep(50);
    expect(server!.rooms.gamesRunning()).toBe(0);
    b.send({ t: 'start' });
    await b.next('start');
    a.send({ t: 'rematch' });
    a.send({ t: 'start' });
    expect(await errorOf(a)).toMatch(/server is busy/);
    expect(server!.rooms.rooms.get(room)?.connectedCount()).toBe(1);
  });

  it('a refused Create or Join leaves the player in the room they were in', async () => {
    const port = await start({ maxGames: 1 });
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    const roomA = ((await a.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>).room;
    const b = await client(port);
    b.send({ t: 'create', name: 'Bogdan', token: 'token-bogdan-1' });
    const roomB = ((await b.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>).room;
    b.send({ t: 'start' });
    await b.next('start');

    // Serverul e plin: Ana cere o cameră nouă și e refuzată, dar camera ei rămâne, cu ea înăuntru.
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    expect(await errorOf(a)).toMatch(/server is busy/);
    expect(server!.rooms.rooms.get(roomA)?.connectedCount()).toBe(1);
    // Nici în meciul început al lui Bogdan nu poate intra; rămâne tot în camera ei.
    a.send({ t: 'join', room: roomB, name: 'Ana', token: 'token-ana-123' });
    expect(await errorOf(a)).toMatch(/already started/);
    expect(server!.rooms.rooms.get(roomA)?.connectedCount()).toBe(1);
    // Iar camera ei merge mai departe.
    a.send({ t: 'civ', civ: 'daci' });
    const lobby = (await a.next('lobby')) as Extract<ServerMsg, { t: 'lobby' }>;
    expect(lobby.room).toBe(roomA);
    expect(lobby.slots[lobby.you]?.civ).toBe('daci');
  });

  it('keeps one compressed copy per file in memory, also when the game is rebuilt while the server runs', async () => {
    const port = await start();
    const dist = join(tmp, 'dist');
    mkdirSync(join(dist, 'assets'));
    const file = join(dist, 'assets', 'game.js');
    const build = (n: number) => {
      writeFileSync(file, `let version = ${n};\n`.repeat(500));
      utimesSync(file, new Date(2020, 0, n), new Date(2020, 0, n)); // fiecare build are altă dată
      precompress(dist);
    };
    build(1);
    await get(port, '/assets/game.js', 'GET', { 'accept-encoding': 'br' });
    const size = compressedCacheSize();
    for (let n = 2; n <= 5; n++) {
      build(n);
      const res = await get(port, '/assets/game.js', 'GET', { 'accept-encoding': 'br' });
      expect(Number(res.headers['content-length'])).toBe(statSync(file + '.br').size); // versiunea nouă
    }
    expect(compressedCacheSize()).toBe(size);
  });

  it('sends only an encoding the browser accepts (Accept-Encoding with q-values)', async () => {
    expect(pickEncoding('gzip, deflate, br, zstd')).toBe('br');
    expect(pickEncoding('br;q=0, gzip')).toBe('gzip');
    expect(pickEncoding('gzip;q=0, br;q=0')).toBeNull();
    expect(pickEncoding('gzip;q=1, br;q=0.5')).toBe('gzip');
    expect(pickEncoding('*')).toBe('br');
    expect(pickEncoding('*;q=0')).toBeNull();
    expect(pickEncoding('identity')).toBeNull();
    expect(pickEncoding('')).toBeNull();

    const port = await start();
    const dist = join(tmp, 'dist');
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'assets', 'game.js'), 'let a = 1;\n'.repeat(500));
    precompress(dist);
    const gz = await get(port, '/assets/game.js', 'GET', { 'accept-encoding': 'br;q=0, gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    const none = await get(port, '/assets/game.js', 'GET', { 'accept-encoding': 'br;q=0, gzip;q=0' });
    expect(none.headers['content-encoding']).toBeUndefined();
  });

  it('starts no new games while the server is overloaded', async () => {
    const port = await start();
    server!.rooms.load.overloaded = () => true;
    const a = await client(port);
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    expect(await errorOf(a)).toMatch(/would slow down the ones already running/);
    server!.rooms.load.overloaded = () => false;
    a.send({ t: 'create', name: 'Ana', token: 'token-ana-123' });
    await a.next('lobby');
  });

  it('fits two games on the free Render plan and notices when the server falls behind', async () => {
    expect(gamesFor(0.15)).toBe(2); // planul gratuit
    expect(gamesFor(0.5)).toBe(7);
    expect(gamesFor(0.02)).toBe(1);

    // Bucla meciurilor pornește de fiecare dată cu 70 ms mai târziu decât trebuie: serverul nu mai ține pasul.
    const late = new LoadMeter(64, 0.75, 0.1, 100);
    const onTime = new LoadMeter(64, 0.75, 0.1, 100);
    const until = performance.now() + 1100;
    while (performance.now() < until) {
      late.tick(103, 33);
      onTime.tick(34, 33);
      await sleep(50);
    }
    expect(late.overloaded()).toBe(true);
    expect(onTime.overloaded()).toBe(false);
    // Cu foarte puțin procesor primit, orice calcul îl umple.
    const tiny = new LoadMeter(0.000001, 0.75, 0.1, 100);
    const t0 = performance.now();
    while (performance.now() - t0 < 1050) {
      for (let i = 0, x = 0; i < 1e5; i++) x += i;
      tiny.tick(33, 33);
      await sleep(20);
    }
    expect(tiny.overloaded()).toBe(true);
  });
});
