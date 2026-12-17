// Camerele de multiplayer: fiecare cameră are un UUID, până la 4 oameni, iar locurile goale le joacă AI-ul.
// Serverul rulează simularea (e „autoritar”): browserele trimit doar comenzi (cumpără un upgrade),
// iar serverul le trimite înapoi starea meciului de ~15 ori pe secundă. Așa nimeni nu poate trișa
// modificând jocul din browser, iar dacă cineva iese, meciul continuă (AI-ul îi preia imperiul).

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { PLAYABLE_CIVS, type CivId } from '../src/game/civs';
import { SIM_DT } from '../src/game/config';
import { UPGRADE_BY_ID, type UpgradeId } from '../src/game/economy';
import { Rng } from '../src/game/rng';
import { Simulation, type SimEvent } from '../src/game/sim';
import {
  MP_PATH,
  ROOM_SIZE,
  SNAPSHOT_EVERY,
  cleanName,
  encodeSnapshot,
  isCivId,
  isFormationPick,
  isRoomId,
  type ClientMsg,
  type LobbySlot,
  type ServerMsg,
} from '../src/net/protocol';

/** Limită de siguranță: câte camere poate ține serverul deodată. */
const MAX_ROOMS = 200;
/** După cât timp fără niciun om conectat se închide o cameră (meci început sau terminat). */
const EMPTY_ROOM_TTL_MS = 2 * 60_000;
/** Pași de simulare pe secundă. */
const TICK_MS = SIM_DT * 1000;

interface Member {
  name: string;
  token: string;
  civ: CivId | null;
  socket: WebSocket | null;
}

class Room {
  readonly slots: (Member | null)[] = Array(ROOM_SIZE).fill(null);
  host = 0;
  sim: Simulation | null = null;
  private acc = 0;
  private ticks = 0;
  private sentHistory = 0;
  private pendingEvents: SimEvent[] = [];
  emptySince: number | null = null;

  constructor(readonly id: string) {}

  get started(): boolean {
    return this.sim !== null;
  }

  online(): boolean[] {
    return this.slots.map((m) => !!m?.socket);
  }

  connectedCount(): number {
    return this.slots.filter((m) => m?.socket).length;
  }

  slotOf(socket: WebSocket): number {
    return this.slots.findIndex((m) => m?.socket === socket);
  }

  /** Un om intră în cameră. Întoarce poziția lui sau un mesaj de eroare. */
  join(socket: WebSocket, name: string, token: string): number | string {
    // Cine a mai fost în cameră (același browser) își recapătă locul, chiar și în timpul meciului.
    const back = this.slots.findIndex((m) => m?.token === token);
    if (back >= 0) {
      const m = this.slots[back]!;
      if (m.socket && m.socket !== socket) m.socket.close(4000, 'Joined from another tab');
      m.socket = socket;
      if (!this.started) m.name = name;
      this.sim?.setHuman(back, true);
      return back;
    }
    if (this.started) return 'This game has already started.';
    const free = this.slots.findIndex((m) => m === null);
    if (free < 0) return 'This room is full (4 players).';
    this.slots[free] = { name, token, civ: null, socket };
    if (!this.slots[this.host]) this.host = free;
    return free;
  }

  /** Un om iese (a închis pagina sau a apăsat „Leave”). */
  leave(socket: WebSocket): void {
    const slot = this.slotOf(socket);
    if (slot < 0) return;
    const m = this.slots[slot]!;
    m.socket = null;
    if (this.started) {
      // În timpul meciului locul rămâne al lui (poate reveni), dar până atunci joacă AI-ul.
      this.sim!.setHuman(slot, false);
    } else {
      this.slots[slot] = null;
      if (slot === this.host) {
        const next = this.slots.findIndex((x) => x?.socket);
        this.host = next >= 0 ? next : 0;
      }
    }
    this.broadcastLobby();
  }

  setCiv(socket: WebSocket, civ: CivId | null): void {
    const slot = this.slotOf(socket);
    if (slot < 0 || this.started) return;
    // Mai mulți jucători pot alege aceeași civilizație (primesc culori diferite în joc).
    this.slots[slot]!.civ = civ;
    this.broadcastLobby();
  }

  start(socket: WebSocket): void {
    if (this.started || this.slotOf(socket) !== this.host) return;
    const seed = (Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0;
    const rng = new Rng(seed);
    // Cine n-a ales civilizație primește una la întâmplare dintre cele rămase; la fel și AI-ul.
    const taken = new Set(this.slots.map((m) => m?.civ).filter((c): c is CivId => !!c));
    const free = rng.shuffle(PLAYABLE_CIVS.map((c) => c.id).filter((c) => !taken.has(c)));
    const civs = this.slots.map((m) => m?.civ ?? free.shift()!);
    this.slots.forEach((m, i) => m && (m.civ = civs[i]));
    const humans = this.slots.flatMap((m, i) => (m ? [i] : []));
    this.sim = new Simulation({ civs, humanSlot: -1, humanSlots: humans, seed });
    for (let i = 0; i < ROOM_SIZE; i++) if (this.slots[i]?.socket) this.sendStart(i);
    this.sentHistory = this.sim.history.length;
  }

  /** Trimite cuiva starea completă a meciului (la start sau când revine în joc). */
  sendStart(slot: number): void {
    const sim = this.sim!;
    const m = this.slots[slot]!;
    send(m.socket, {
      t: 'start',
      room: this.id,
      you: slot,
      civs: sim.players.map((p) => p.civ.id),
      humans: sim.players.filter((p) => p.isHuman).map((p) => p.slot),
      names: this.slots.map((x) => x?.name ?? null),
      history: sim.history,
      snap: encodeSnapshot(sim, this.online(), [], []),
    });
  }

  command(socket: WebSocket, msg: ClientMsg): void {
    const slot = this.slotOf(socket);
    if (slot < 0 || !this.sim) return;
    if (msg.t === 'buy' && msg.id in UPGRADE_BY_ID) this.sim.buy(slot, msg.id as UpgradeId);
    else if (msg.t === 'reinforce') this.sim.callReinforcements(slot);
    else if (msg.t === 'wrath') this.sim.castWrath(slot);
    else if (msg.t === 'hero' && Number.isInteger(msg.lane)) this.sim.buyHero(slot, msg.lane);
    else if (msg.t === 'formation' && isFormationPick(msg.pick)) this.sim.chooseFormation(slot, msg.pick);
  }

  /** Avansează meciul cu timpul real scurs și trimite starea tuturor. */
  tick(elapsedMs: number): void {
    const sim = this.sim;
    if (!sim || sim.isOver) return;
    this.acc += Math.min(elapsedMs, 250);
    while (this.acc >= TICK_MS) {
      this.acc -= TICK_MS;
      sim.step(SIM_DT);
      this.pendingEvents.push(...sim.takeEvents());
      this.ticks++;
      if (this.ticks % SNAPSHOT_EVERY === 0 || sim.isOver) this.broadcastSnapshot();
      if (sim.isOver) break;
    }
  }

  private broadcastSnapshot(): void {
    const sim = this.sim!;
    const snap = encodeSnapshot(sim, this.online(), this.pendingEvents, sim.history.slice(this.sentHistory));
    this.pendingEvents = [];
    this.sentHistory = sim.history.length;
    const data = JSON.stringify(snap);
    for (const m of this.slots) if (m?.socket?.readyState === WebSocket.OPEN) m.socket.send(data);
  }

  broadcastLobby(): void {
    if (this.started) return;
    const slots = this.slots.map((m): LobbySlot | null => (m ? { name: m.name, civ: m.civ, connected: !!m.socket } : null));
    this.slots.forEach((m, you) => send(m?.socket ?? null, { t: 'lobby', room: this.id, you, host: this.host, slots }));
  }
}

function send(socket: WebSocket | null, msg: ServerMsg): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

/** Toate camerele unui server. */
export class RoomServer {
  readonly rooms = new Map<string, Room>();
  private readonly roomOf = new Map<WebSocket, Room>();
  // Compresia (permessage-deflate) micșorează de câteva ori stările trimise: sunt mult text cu numere.
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: { threshold: 1024 } });
  private timer: NodeJS.Timeout;
  private last = performance.now();

  constructor() {
    this.wss.on('connection', (ws) => this.onConnection(ws));
    this.timer = setInterval(() => this.loop(), TICK_MS);
  }

  /**
   * Leagă serverul de camere de un server HTTP existent (al nostru în producție, al lui Vite în dezvoltare).
   * Răspundem doar la cererile pe calea MP_PATH; restul (de ex. reîncărcarea paginii din Vite) le lăsăm în pace.
   */
  attach(http: Server): void {
    http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== MP_PATH) return;
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
    });
  }

  close(): void {
    clearInterval(this.timer);
    this.wss.close();
  }

  private loop(): void {
    const now = performance.now();
    const elapsed = now - this.last;
    this.last = now;
    for (const room of this.rooms.values()) {
      room.tick(elapsed);
      // Camerele fără nimeni conectat dispar după un timp (în lobby, imediat).
      if (room.connectedCount() > 0) room.emptySince = null;
      else if (!room.started) this.rooms.delete(room.id);
      else if (room.emptySince === null) room.emptySince = Date.now();
      else if (Date.now() - room.emptySince > EMPTY_ROOM_TTL_MS) this.rooms.delete(room.id);
    }
  }

  private onConnection(ws: WebSocket): void {
    // Ping regulat: conexiunile moarte (telefon blocat, Wi-Fi pierdut) sunt închise și AI-ul preia locul.
    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 15_000);

    ws.on('message', (data: RawData) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg && typeof msg === 'object') this.onMessage(ws, msg);
    });
    ws.on('close', () => {
      clearInterval(ping);
      this.leaveRoom(ws);
    });
  }

  private onMessage(ws: WebSocket, msg: ClientMsg): void {
    const room = this.roomOf.get(ws);
    switch (msg.t) {
      case 'create': {
        if (this.rooms.size >= MAX_ROOMS) return send(ws, { t: 'error', message: 'The server is full, try again later.' });
        this.leaveRoom(ws);
        const created = new Room(randomUUID());
        this.rooms.set(created.id, created);
        this.enter(ws, created, msg.name, msg.token);
        return;
      }
      case 'join': {
        const target = isRoomId(msg.room) ? this.rooms.get(msg.room.toLowerCase()) : undefined;
        if (!target) return send(ws, { t: 'error', message: 'No room with this code. Check the code and try again.' });
        if (room !== target) this.leaveRoom(ws);
        this.enter(ws, target, msg.name, msg.token);
        return;
      }
      case 'leave':
        return this.leaveRoom(ws);
      case 'civ':
        if (msg.civ === null || isCivId(msg.civ)) room?.setCiv(ws, msg.civ);
        return;
      case 'start':
        return room?.start(ws);
      case 'buy':
      case 'reinforce':
      case 'wrath':
      case 'hero':
      case 'formation':
        return room?.command(ws, msg);
    }
  }

  private enter(ws: WebSocket, room: Room, name: unknown, token: unknown): void {
    const tok = typeof token === 'string' && token.length >= 8 && token.length <= 64 ? token : randomUUID();
    const slot = room.join(ws, cleanName(name), tok);
    if (typeof slot === 'string') return send(ws, { t: 'error', message: slot });
    this.roomOf.set(ws, room);
    if (room.started) room.sendStart(slot);
    else room.broadcastLobby();
  }

  private leaveRoom(ws: WebSocket): void {
    const room = this.roomOf.get(ws);
    if (!room) return;
    this.roomOf.delete(ws);
    room.leave(ws);
  }
}
