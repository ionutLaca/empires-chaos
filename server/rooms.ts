// Camerele de multiplayer: fiecare cameră are un UUID, până la 4 oameni, iar locurile goale le joacă AI-ul.
// Serverul rulează simularea (e „autoritar”): browserele trimit doar comenzi (cumpără un upgrade),
// iar serverul le trimite înapoi starea meciului de 9 ori pe secundă. Așa nimeni nu poate trișa
// modificând jocul din browser, iar dacă cineva iese, meciul continuă (AI-ul îi preia imperiul).
//
// Securitate (vezi și README): orice mesaj de la un browser e tratat ca nesigur. Serverul îl verifică,
// iar o eroare neprevăzută închide cel mult camera în care s-a produs, niciodată tot serverul.
// Limitele de mai jos (conexiuni, camere, mesaje pe secundă) opresc pe cineva să-l sufoce singur.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { pickCivs, type CivId } from '../src/game/civs';
import { PACE, SIM_DT } from '../src/game/config';
import { FORMATION_EVENT } from '../src/game/formations';
import { Simulation, type SimEvent } from '../src/game/sim';
import {
  CLOSE_BUSY,
  CLOSE_FLOOD,
  CLOSE_OTHER_TAB,
  CLOSE_OUTDATED,
  CLOSE_ROOM_ERROR,
  MP_PATH,
  MP_VERSION,
  ROOM_SIZE,
  SNAPSHOT_EVERY,
  STATS_EVERY,
  cleanName,
  encodeSnapshot,
  isCivId,
  isFormationPick,
  isRoomId,
  isUpgradeId,
  packMoving,
  packSnapshot,
  snapshotFor,
  type ClientMsg,
  type LobbySlot,
  type ServerMsg,
} from '../src/net/protocol';
import { LoadMeter, cpuLimit, gamesFor } from './load';

/**
 * Cât așteptăm pe cineva căruia i-a căzut conexiunea (de ex. i s-a blocat telefonul): atât rămâne deschis un meci fără
 * niciun om în el și atât își păstrează locul în cameră, pentru revanșă, cine a jucat în meciul dinainte.
 */
const AWAY_MS = 2 * 60_000;
/** Cât ține un pas de simulare, în milisecunde adevărate. */
const TICK_MS = (SIM_DT / PACE) * 1000;
/** Câți octeți netrimiși pot aștepta pentru un jucător: peste atât nu mai citește sau e cu mult în urmă. */
export const MAX_UNSENT_BYTES = 1_000_000;

/** Setările conexiunilor WebSocket (separat, pentru că `closeTimeout` lipsește încă din tipurile bibliotecii `ws`). */
const WSS_OPTIONS = {
  noServer: true,
  /** Niciun mesaj de la browser nu are nevoie de mai mult de câteva sute de octeți. */
  maxPayload: 4096,
  /** Compresia micșorează stările trimise de ~4 ori: chiar și în binar, două stări la rând seamănă mult. */
  perMessageDeflate: { threshold: 1024 },
  /** Cât așteptăm ca browserul să închidă și el o conexiune pe care o închidem noi; după aceea o rupem. */
  closeTimeout: 5000,
};

/**
 * Limitele serverului. Valorile implicite sunt gândite pentru planul gratuit de pe Render (foarte puțin procesor);
 * pe un server mai mare se pot ridica din variabilele de mediu MAX_ROOMS, MAX_CONNECTIONS etc.
 */
export interface RoomLimits {
  /** Câte camere pot exista deodată (cele din lobby consumă foarte puțin; limita pentru meciuri e maxGames). */
  maxRooms: number;
  /**
   * Câte meciuri pot rula deodată (fiecare rulează o simulare întreagă, de 18 ori pe secundă). Implicit, câte
   * încap pe procesorul serverului (vezi server/load.ts): 2 pe planul gratuit Render.
   */
  maxGames: number;
  /** Câte conexiuni WebSocket deschise, în total. */
  maxConnections: number;
  /** Câte conexiuni de la aceeași adresă IP (prieteni din aceeași casă au aceeași adresă). */
  maxConnectionsPerIp: number;
  /** Câte camere poate avea deschise în același timp aceeași adresă IP. */
  maxRoomsPerIp: number;
  /** Câte meciuri pornite de la aceeași adresă IP pot rula deodată: altfel un singur om ar ocupa toate locurile. */
  maxGamesPerIp: number;
  /** Câte mesaje pe secundă primim de la un browser; cele în plus sunt ignorate. */
  messagesPerSecond: number;
  /** De la câte mesaje într-o secundă închidem conexiunea (nimeni nu dă atâtea clicuri). */
  floodPerSecond: number;
  /** De câte ori pe minut se poate intra în camere de la o adresă IP: la fiecare intrare într-un meci pleacă toată starea lui. */
  entersPerMinute: number;
  /** La Battle Formations: după câte secunde alege calculatorul pentru cine n-a ales. */
  formationSeconds: number;
  /**
   * De pe ce site-uri (în afară de serverul însuși și de localhost) poate fi folosit serverul dintr-un browser.
   * Jocul de pe GitHub Pages e pe alt domeniu decât serverul de pe Render, deci trebuie trecut aici.
   */
  allowedOrigins: string[];
}

const envNumber = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function defaultLimits(): RoomLimits {
  return {
    maxRooms: envNumber('MAX_ROOMS', 20),
    maxGames: envNumber('MAX_GAMES', gamesFor(cpuLimit())),
    maxConnections: envNumber('MAX_CONNECTIONS', 100),
    maxConnectionsPerIp: envNumber('MAX_CONNECTIONS_PER_IP', 8),
    maxRoomsPerIp: envNumber('MAX_ROOMS_PER_IP', 3),
    maxGamesPerIp: envNumber('MAX_GAMES_PER_IP', 1),
    messagesPerSecond: 20,
    floodPerSecond: 100,
    entersPerMinute: 40,
    formationSeconds: FORMATION_EVENT.onlineSeconds,
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'https://ionutlaca.github.io')
      .split(',')
      .map((o) => o.trim().toLowerCase())
      .filter(Boolean),
  };
}

/** Adresa pusă de Cloudflare, prin care trece tot ce ajunge la Render. În altă parte, antetul l-ar putea scrie oricine. */
function cloudflareIp(req: IncomingMessage): string | undefined {
  const header = process.env.RENDER ? req.headers['cf-connecting-ip'] : undefined;
  return String(header ?? '').split(',').at(-1)!.trim() || undefined;
}

/**
 * Adresa IP a celui care se conectează. Pe Render vine de la Cloudflare. În spatele altui proxy (sau dacă acela lipsește)
 * vine în antetul X-Forwarded-For, pe care îl poate falsifica cineva care scrie singur cereri: atunci ocolește limitele
 * pe IP, dar nu și pe cele totale (camere, conexiuni).
 */
export function clientIp(req: IncomingMessage): string {
  const real = cloudflareIp(req);
  if (real) return real;
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || 'unknown';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Browserele trimit la WebSocket antetul Origin (site-ul de pe care vine pagina). Acceptăm doar pagina servită
 * chiar de acest server, localhost (dezvoltare) și site-urile din `allowed`; așa alte site-uri nu pot folosi
 * serverul prin browserele vizitatorilor lor. Fără Origin e un program, nu un browser: îl lăsăm, cu limitele lui.
 */
export function originAllowed(req: IncomingMessage, allowed: string[]): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // de ex. „null”, de la fișiere locale sau iframe-uri izolate
  }
  if (url.host === req.headers.host) return true;
  if (LOCAL_HOSTS.has(url.hostname)) return true;
  return allowed.includes(url.origin.toLowerCase());
}

/** Refuză o cerere Upgrade și închide conexiunea. */
function refuseUpgrade(socket: Duplex, status: string): void {
  // O conexiune ruptă chiar acum dă o eroare, iar o eroare pe care n-o ascultă nimeni oprește tot serverul.
  socket.on('error', () => {});
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

/** Schimbă cu `by` numărul ținut pentru o adresă IP; la 0 o uită, ca lista să nu crească la nesfârșit. */
function countIp(counts: Map<string, number>, ip: string, by: 1 | -1): void {
  const n = (counts.get(ip) ?? 0) + by;
  if (n > 0) counts.set(ip, n);
  else counts.delete(ip);
}

interface Member {
  name: string;
  token: string;
  /** Imperiul ales (null = la întâmplare). Rămâne și pentru revanșă. */
  civ: CivId | null;
  socket: WebSocket | null;
  /** Când i-a căzut conexiunea; null cât e conectat și dacă a ieșit el („Main menu”). */
  droppedAt: number | null;
  /** E încă pe ecranul de final al meciului dinainte. Dacă revanșa pornește fără el, joacă AI-ul până vine. */
  results: boolean;
}

/** E acum în lobby sau în meci: conectat și plecat de pe ecranul de final al meciului dinainte. */
const isHere = (m: Member | null): boolean => !!m?.socket && !m.results;
/** E conectat sau i-a căzut conexiunea de curând, deci poate reveni. */
const isExpected = (m: Member | null): boolean => !!m && (!!m.socket || (m.droppedAt !== null && Date.now() - m.droppedAt < AWAY_MS));

class Room {
  readonly slots: (Member | null)[] = Array(ROOM_SIZE).fill(null);
  /** Adresa celui care a creat camera (pentru limita de camere pe IP). */
  creatorIp = '';
  /** Adresa celui care a pornit meciul (pentru limita de meciuri pe IP). */
  starterIp = '';
  /** Cine pornește meciul: cine a creat camera; dacă iese sau e încă la rezultate, primul din lobby (vezi checkHost). */
  host = 0;
  /** Meciul; null în lobby, adică și după ce s-a terminat (vezi reopen). */
  sim: Simulation | null = null;
  /** A avut deja un meci: cui îi cade conexiunea în lobby i se păstrează locul un timp, pentru revanșă. */
  private played = false;
  private acc = 0;
  /** Pașii făcuți de la ultima stare trimisă. */
  private ticks = 0;
  /** Un jucător tocmai a cumpărat sau a pornit ceva: starea următoare pleacă la primul pas, ca răspunsul să se vadă repede. */
  private answer = false;
  private sentHistory = 0;
  /** Timpul jocului la care s-au trimis ultima dată statisticile jucătorilor. */
  private statsSentAt = -Infinity;
  /** Timpul jocului la ultima stare trimisă: vrăjile preoților de după ea sunt noi pentru browsere. */
  private sentAt = 0;
  private pendingEvents: SimEvent[] = [];
  /** De câte milisecunde se alege formația (0 = nu se alege). */
  private choiceMs = 0;
  emptySince: number | null = null;

  constructor(
    readonly id: string,
    private readonly limits: RoomLimits,
  ) {}

  get started(): boolean {
    return this.sim !== null;
  }

  /** Meciul rulează acum (unul terminat nu mai calculează nimic). */
  get running(): boolean {
    return this.sim !== null && !this.sim.isOver;
  }

  online(): boolean[] {
    return this.slots.map(isHere);
  }

  /** E cineva în lobby sau în meci? (Cine e încă la rezultatele meciului dinainte nu se pune.) */
  get occupied(): boolean {
    return this.slots.some(isHere);
  }

  /** Câte locuri sunt ale unor oameni, conectați sau nu. */
  get members(): number {
    return this.slots.filter(Boolean).length;
  }

  connectedCount(): number {
    return this.slots.filter((m) => m?.socket).length;
  }

  slotOf(socket: WebSocket): number {
    return this.slots.findIndex((m) => m?.socket === socket);
  }

  /** De ce nu poate intra cineva cu acest token (sau null dacă poate). Nu schimbă nimic. */
  joinProblem(token: string): string | null {
    if (this.slots.some((m) => m?.token === token)) return null;
    if (this.started) return 'This game has already started. Try again when it ends.';
    if (!this.slots.includes(null)) return 'This room is full (4 players).';
    return null;
  }

  /** Un om intră în cameră. Întoarce poziția lui sau un mesaj de eroare. */
  join(socket: WebSocket, name: string, token: string): number | string {
    const problem = this.joinProblem(token);
    if (problem) return problem;
    // Cine a mai fost în cameră (același browser) își recapătă locul, chiar și în timpul meciului.
    const back = this.slots.findIndex((m) => m?.token === token);
    if (back >= 0) {
      const m = this.slots[back]!;
      if (m.socket && m.socket !== socket) m.socket.close(CLOSE_OTHER_TAB, 'Joined from another tab');
      Object.assign(m, { socket, droppedAt: null, results: false });
      if (!this.started) m.name = name;
      this.sim?.setHuman(back, true);
      return back;
    }
    const free = this.slots.findIndex((m) => m === null);
    this.slots[free] = { name, token, civ: null, socket, droppedAt: null, results: false };
    return free;
  }

  /** Un om iese: a apăsat „Leave room” sau „Main menu” ori, cu `dropped`, a închis pagina sau i-a căzut conexiunea. */
  leave(socket: WebSocket, dropped: boolean): void {
    const slot = this.slotOf(socket);
    if (slot < 0) return;
    const m = this.slots[slot]!;
    m.socket = null;
    m.droppedAt = dropped ? Date.now() : null;
    // În timpul meciului locul rămâne al lui (poate reveni), dar până atunci joacă AI-ul.
    if (this.sim) this.sim.setHuman(slot, false);
    else if (!dropped || !this.played) this.slots[slot] = null;
    this.broadcastLobby();
  }

  /** În lobby, eliberează locurile celor cărora le-a căzut conexiunea de prea mult timp. */
  dropAbsent(): void {
    if (this.slots.every((m) => !m || isExpected(m))) return;
    this.slots.forEach((m, i) => !isExpected(m) && (this.slots[i] = null));
    this.broadcastLobby();
  }

  /**
   * Meciul s-a terminat (sau nu-l mai joacă niciun om): camera redevine lobby, cu același cod, pentru revanșă. Rămâne cine
   * e conectat sau abia i-a căzut conexiunea, cu imperiul ales; fiecare stă la rezultate cât vrea și vine cu `rematch`.
   * `first`: cine a cerut revanșa înainte de final; el e deja în lobby.
   */
  reopen(first: Member | null = null): void {
    this.sim = null;
    this.emptySince = null;
    this.slots.forEach((m, i) => {
      if (isExpected(m)) m!.results = m !== first;
      else this.slots[i] = null;
    });
    this.broadcastLobby();
  }

  /**
   * Meciul a rămas doar între calculatoare: castelele celor din el au căzut toate (se pune și cine poate încă reveni).
   * Atunci oricine din cameră poate cere revanșa fără să aștepte finalul.
   */
  get onlyComputersLeft(): boolean {
    return !this.slots.some((m, i) => isExpected(m) && !m!.results && this.sim!.players[i].castle.alive);
  }

  /** Cineva apasă „Rematch”: intră în lobby sau, dacă revanșa a pornit fără el, direct în meci. */
  rematch(socket: WebSocket): void {
    const slot = this.slotOf(socket);
    const m = this.slots[slot];
    if (!m) return;
    if (!m.results && this.sim && this.onlyComputersLeft) return this.reopen(m);
    if (!m.results) return;
    m.results = false;
    if (this.sim) {
      this.sim.setHuman(slot, true);
      this.sendStart(slot);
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

  canStart(socket: WebSocket): boolean {
    return !this.started && this.slotOf(socket) === this.host && isHere(this.slots[this.host]);
  }

  start(socket: WebSocket): void {
    if (!this.canStart(socket)) return;
    const seed = (Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0;
    // Cine n-a ales civilizație primește una la întâmplare dintre cele rămase; la fel și AI-ul.
    const civs = pickCivs(this.slots.map((m) => m?.civ ?? null), seed);
    const humans = this.slots.flatMap((m, i) => (isHere(m) ? [i] : []));
    this.sim = new Simulation({ civs, humanSlot: -1, humanSlots: humans, seed });
    this.played = true;
    // Camera poate să fi avut deja un meci: nimic din ce s-a trimis atunci nu se numără la acesta.
    this.acc = this.ticks = this.sentAt = this.choiceMs = 0;
    this.answer = false;
    this.statsSentAt = -Infinity;
    this.pendingEvents = [];
    this.sentHistory = this.sim.history.length;
    for (const i of humans) this.sendStart(i);
    // Cine e încă la rezultate află că revanșa a pornit.
    this.broadcastLobby();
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
      snap: snapshotFor(encodeSnapshot(sim, this.online(), [], []), slot),
    });
  }

  command(socket: WebSocket, msg: ClientMsg): void {
    const slot = this.slotOf(socket);
    // Cât e încă la rezultatele meciului dinainte, în acesta joacă AI-ul pentru el.
    if (!this.sim || !isHere(this.slots[slot] ?? null)) return;
    // O comandă refuzată nu schimbă nimic: cine tot trimite din astea nu primește (și nu costă) stări în plus.
    if (this.obey(this.sim, slot, msg)) this.answer = true;
  }

  /** Face ce cere jucătorul, dacă are voie; true dacă s-a schimbat ceva. */
  private obey(sim: Simulation, slot: number, msg: ClientMsg): boolean {
    if (msg.t === 'buy' && isUpgradeId(msg.id)) return sim.buy(slot, msg.id, Number.isInteger(msg.lane) ? msg.lane : undefined);
    if (msg.t === 'rebuild' && Number.isInteger(msg.lane)) return sim.rebuild(slot, msg.lane);
    if (msg.t === 'reinforce') return sim.callReinforcements(slot);
    if (msg.t === 'wrath') return sim.castWrath(slot);
    if (msg.t === 'hero' && Number.isInteger(msg.lane) && (msg.hero === 0 || msg.hero === 1)) return sim.buyHero(slot, msg.lane, msg.hero);
    if (msg.t === 'formation' && isFormationPick(msg.pick)) return sim.chooseFormation(slot, msg.pick);
    return false;
  }

  /** Avansează meciul cu timpul real scurs și trimite starea tuturor. */
  tick(elapsedMs: number): void {
    const sim = this.sim;
    if (!sim) return;
    this.timeChoice(sim, elapsedMs);
    this.acc += Math.min(elapsedMs, 250);
    while (this.acc >= TICK_MS) {
      this.acc -= TICK_MS;
      sim.step(SIM_DT);
      this.pendingEvents.push(...sim.takeEvents());
      if (++this.ticks >= SNAPSHOT_EVERY || this.answer || sim.isOver) this.broadcastSnapshot();
      if (sim.isOver) return this.reopen();
    }
  }

  /** Cât se alege formația, jocul stă pe loc pentru toți: după un timp alege calculatorul pentru cine n-a ales. */
  private timeChoice(sim: Simulation, elapsedMs: number): void {
    const choice = sim.formationChoice;
    this.choiceMs = choice ? this.choiceMs + elapsedMs : 0;
    if (!choice) return;
    const left = this.limits.formationSeconds - this.choiceMs / 1000;
    if (left > 0) choice.left = Math.ceil(left);
    else sim.finishFormationChoice();
  }

  private broadcastSnapshot(): void {
    const sim = this.sim!;
    this.ticks = 0;
    this.answer = false;
    // Statisticile (pentru grafice și ecranul de final) doar o dată pe secundă și la final.
    const withStats = sim.time - this.statsSentAt >= STATS_EVERY || sim.isOver;
    if (withStats) this.statsSentAt = sim.time;
    const casts = sim.casts.filter((c) => c.time > this.sentAt);
    this.sentAt = sim.time;
    const snap = encodeSnapshot(sim, this.online(), this.pendingEvents, sim.history.slice(this.sentHistory), withStats, casts);
    if (this.onlyComputersLeft) snap.rematch = true;
    this.pendingEvents = [];
    this.sentHistory = sim.history.length;
    const moving = packMoving(snap);
    this.slots.forEach((m, slot) => m && isHere(m) && transmit(m.socket, packSnapshot(snapshotFor(snap, slot), moving)));
  }

  /** Gazda e mereu cineva din lobby: altfel ceilalți ar aștepta după un om care a ieșit ori se uită încă la rezultate. */
  private checkHost(): void {
    const first = this.slots.findIndex(isHere);
    if (!isHere(this.slots[this.host]) && first >= 0) this.host = first;
  }

  /** Cine e în cameră, pentru toți cei din lobby; în timpul meciului, doar pentru cine e încă la rezultatele celui dinainte. */
  broadcastLobby(): void {
    const { started } = this;
    if (!started) this.checkHost();
    const slots = this.slots.map((m): LobbySlot | null => (m ? { name: m.name, civ: m.civ, connected: !!m.socket, results: m.results } : null));
    this.slots.forEach((m, you) => {
      if (m && (!started || m.results)) send(m.socket, { t: 'lobby', room: this.id, you, host: this.host, started, slots });
    });
  }
}

/** Tokenul trimis de browser, dacă arată normal; altfel unul nou (deci un om nou, fără loc de recuperat). */
function validToken(token: unknown): string {
  return typeof token === 'string' && token.length >= 8 && token.length <= 64 ? token : randomUUID();
}

/**
 * Trimite ceva unui browser. Ce nu apucă să plece se adună în memoria serverului, așa că pe cine nu mai citește de mult
 * îl deconectăm: poate reveni, iar într-un meci joacă AI-ul până atunci.
 */
function transmit(socket: WebSocket | null, data: string | Uint8Array): void {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > MAX_UNSENT_BYTES) socket.terminate();
  else socket.send(data);
}

function send(socket: WebSocket | null, msg: ServerMsg): void {
  transmit(socket, JSON.stringify(msg));
}

/** Toate camerele unui server. */
export class RoomServer {
  readonly rooms = new Map<string, Room>();
  readonly limits: RoomLimits;
  private readonly roomOf = new Map<WebSocket, Room>();
  private readonly ipOf = new Map<WebSocket, string>();
  /** Conexiunile primite, pe adrese IP. */
  private readonly connectionsPerIp = new Map<string, number>();
  /** Toate conexiunile deschise, pe adrese IP: și cele refuzate, cât timp încă se închid. */
  private readonly openPerIp = new Map<string, number>();
  private readonly wss = new WebSocketServer(WSS_OPTIONS);
  private timer: NodeJS.Timeout;
  private last = performance.now();
  /** Cât de încărcat e serverul (procesor folosit, întârzieri ale buclei). */
  readonly load = new LoadMeter(cpuLimit());
  private loggedBusyAt = -Infinity;

  constructor(limits: Partial<RoomLimits> = {}) {
    this.limits = { ...defaultLimits(), ...limits };
    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => this.onConnection(ws, req));
    this.timer = setInterval(() => this.loop(), TICK_MS);
  }

  /**
   * Leagă serverul de camere de un server HTTP existent (al nostru în producție, al lui Vite în dezvoltare).
   * Răspundem la cererile pe calea MP_PATH. `shared`: pe același server ascultă și altcineva (reîncărcarea paginii din
   * Vite), deci celelalte cereri le lăsăm în pace; altfel le refuzăm, că nimeni altcineva nu le-ar mai închide.
   */
  attach(http: Server, shared = false): void {
    http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== MP_PATH) return shared ? undefined : refuseUpgrade(socket, '404 Not Found');
      if (!originAllowed(req, this.limits.allowedOrigins)) return refuseUpgrade(socket, '403 Forbidden');
      // Cine e refuzat primește o conexiune doar ca să afle motivul; cine le tot deschide nu mai primește nici atât.
      const open = this.openPerIp.get(clientIp(req)) ?? 0;
      if (open >= 2 * this.limits.maxConnectionsPerIp) return refuseUpgrade(socket, '429 Too Many Requests');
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
    this.load.tick(elapsed, TICK_MS);
    for (const room of this.rooms.values()) {
      try {
        room.tick(elapsed);
      } catch (err) {
        // O greșeală în simulare oprește doar meciul ei; celelalte camere merg mai departe.
        console.error(`Room ${room.id} crashed and was closed:`, err);
        this.closeRoom(room, 'This game ran into an error and was closed. Sorry!');
        continue;
      }
      // Un meci pe care nu-l mai joacă nimeni se închide după un timp; o cameră de lobby, când nu mai are niciun loc ocupat.
      if (!room.started) {
        room.dropAbsent();
        if (room.members === 0) this.rooms.delete(room.id);
      } else if (room.occupied) room.emptySince = null;
      else if (room.emptySince === null) room.emptySince = Date.now();
      else if (Date.now() - room.emptySince > AWAY_MS) this.abandonGame(room);
    }
  }

  /** Închide un meci pe care nu-l mai joacă nimeni. Camera rămâne doar dacă mai e cineva la rezultatele celui dinainte. */
  private abandonGame(room: Room): void {
    if (room.connectedCount() > 0) room.reopen();
    else this.rooms.delete(room.id);
  }

  /** Câte meciuri rulează acum (cele terminate nu mai calculează nimic). */
  gamesRunning(): number {
    let n = 0;
    for (const room of this.rooms.values()) if (room.running) n++;
    return n;
  }

  /** Pe scurt, pentru /health: camere, meciuri din câte încap și procesorul folosit. */
  status(): string {
    return `${this.rooms.size} rooms, ${this.gamesRunning()}/${this.limits.maxGames} games, cpu ${Math.round(this.load.cpu * 100)}%`;
  }

  /**
   * De ce nu poate porni acum încă un meci (sau null dacă poate). Meciurile care rulează au prioritate:
   * nu pornim altul dacă le-ar încetini. `leaving`: meciurile care se închid când pornește cel nou (vezi leftBehind).
   */
  private busyReason(leaving: Room[]): string | null {
    const games = this.gamesRunning() - leaving.length;
    let reason: string | null = null;
    if (games >= this.limits.maxGames) reason = `games ${games}/${this.limits.maxGames}`;
    else if (this.load.overloaded()) reason = `load cpu ${Math.round(this.load.cpu * 100)}% lag ${Math.round(this.load.lag * 100)}%`;
    if (!reason) return null;
    // În jurnalul de pe Render, cel mult o dată pe minut (cineva poate apăsa Start de multe ori).
    if (Date.now() - this.loggedBusyAt > 60_000) {
      this.loggedBusyAt = Date.now();
      console.log(`Server busy, refusing new games (${reason})`);
    }
    return games >= this.limits.maxGames
      ? `The server is busy: ${games === 1 ? 'a game is' : `${games} games are`} already running and there is no room for another one. Try again in a few minutes, or play singleplayer meanwhile.`
      : 'The server is busy right now and another game would slow down the ones already running. Try again in a few minutes, or play singleplayer meanwhile.';
  }

  /**
   * Meciurile pe care le lasă în urmă cine pornește altul: cele în care are un loc (după token) și nu mai e nimeni în afară
   * de el. Se închid abia când pornește cel nou: până atunci se poate întoarce în ele.
   */
  private leftBehind(ws: WebSocket, token: string): Room[] {
    return [...this.rooms.values()].filter(
      (r) => r.running && r.slots.some((m) => m?.token === token) && r.slots.every((m) => !isHere(m) || m!.socket === ws),
    );
  }

  /**
   * De ce nu poate porni încă un meci de la adresa lui `ws` (sau null dacă poate): un singur om ar ocupa altfel toate
   * locurile. Numărăm meciurile pornite de la adresa lui în care mai e cineva de acolo, dar și pe cele rămase goale: omul
   * căruia i-a căzut conexiunea se poate întoarce.
   */
  private tooManyGames(ws: WebSocket, leaving: Room[]): string | null {
    const ip = this.ipOf.get(ws);
    const mine = [...this.rooms.values()].filter(
      (r) =>
        r.running &&
        r.starterIp === ip &&
        !leaving.includes(r) &&
        (!r.occupied || r.slots.some((m) => m?.socket && isHere(m) && m.socket !== ws && this.ipOf.get(m.socket) === ip)),
    );
    return mine.length >= this.limits.maxGamesPerIp
      ? 'Someone on your network is already in a game (maybe in another tab), and the server runs one per network. Try again when it ends, or play singleplayer meanwhile.'
      : null;
  }

  /** Închide o cameră și conexiunile oamenilor din ea (cu un motiv pe care îl vede jucătorul). */
  closeRoom(room: Room, reason: string): void {
    this.rooms.delete(room.id);
    for (const m of room.slots) {
      if (!m?.socket) continue;
      this.roomOf.delete(m.socket);
      m.socket.close(CLOSE_ROOM_ERROR, reason);
      m.socket = null;
    }
  }

  private loggedIpSource = false;

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    // Un mesaj prea lung sau stricat închide doar conexiunea lui (o face biblioteca `ws`). Fără ascultătorul ăsta,
    // eroarea ar opri tot serverul, cu toate meciurile.
    ws.on('error', () => {});
    const ip = clientIp(req);
    // Fără adresa reală, toți jucătorii de pe Render ar părea să vină de la proxy și ar împărți aceeași limită pe IP.
    // Jurnalul spune o dată de unde o luăm (fără adresa însăși, care e a jucătorului).
    if (process.env.RENDER && !this.loggedIpSource) {
      this.loggedIpSource = true;
      const first = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
      const source = cloudflareIp(req) ? `CF-Connecting-IP (${first === ip ? 'same as' : 'not'} the first X-Forwarded-For)` : first && 'X-Forwarded-For';
      if (source) console.log(`Per-IP limits use ${source}.`);
      else console.warn('No client address behind the Render proxy: per-IP limits would apply to everyone together.');
    }
    const fromIp = this.connectionsPerIp.get(ip) ?? 0;
    countIp(this.openPerIp, ip, 1);
    ws.on('close', () => countIp(this.openPerIp, ip, -1));
    // Conexiunea e deja deschisă, dar o închidem imediat cu un motiv pe care browserul îl poate arăta.
    if (!req.url?.endsWith(MP_VERSION)) {
      // WebSocket acceptă cel mult 123 de octeți pentru motiv, iar acesta are 122.
      ws.close(CLOSE_OUTDATED, 'The game was just updated. Reload the page or close and reopen the app. If you still see this, try again in a few minutes.');
      return;
    }
    // Numărăm doar conexiunile primite: cele refuzate mai stau puțin deschise, dar nu ocupă locul altcuiva.
    if (this.ipOf.size >= this.limits.maxConnections) {
      ws.close(CLOSE_BUSY, 'The server is busy right now, try again in a few minutes.');
      return;
    }
    if (fromIp >= this.limits.maxConnectionsPerIp) {
      ws.close(CLOSE_BUSY, 'Too many connections from your network. Close some game tabs and try again.');
      return;
    }
    countIp(this.connectionsPerIp, ip, 1);
    this.ipOf.set(ws, ip);

    // Ping regulat: conexiunile moarte (telefon blocat, Wi-Fi pierdut) sunt închise și AI-ul preia locul.
    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 15_000);

    // Câte mesaje a trimis în secunda curentă (un clic = un mesaj; nimeni nu dă 20 de clicuri pe secundă).
    let windowStart = Date.now();
    let count = 0;
    const countMessage = () => {
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        count = 0;
      }
      if (++count > this.limits.floodPerSecond) ws.close(CLOSE_FLOOD, 'Too many messages.');
    };
    // Și ping-urile costă (la fiecare, biblioteca `ws` răspunde singură), dar nu vin ca mesaje.
    ws.on('ping', countMessage);
    ws.on('pong', countMessage);

    ws.on('message', (data: RawData, isBinary: boolean) => {
      countMessage();
      // Dacă o închidem (chiar acum sau de dinainte), nu mai ascultăm ce trimite.
      if (ws.readyState !== WebSocket.OPEN || count > this.limits.messagesPerSecond || isBinary) return;
      let msg: ClientMsg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
      try {
        this.onMessage(ws, msg);
      } catch (err) {
        // Un mesaj neprevăzut nu are voie să oprească serverul: îl ignorăm și îl notăm în jurnal.
        console.error('Message handling failed:', msg.t, err);
      }
    });
    ws.on('close', () => {
      clearInterval(ping);
      this.leaveRoom(ws, true);
      countIp(this.connectionsPerIp, ip, -1);
      this.ipOf.delete(ws);
    });
  }

  private onMessage(ws: WebSocket, msg: ClientMsg): void {
    const room = this.roomOf.get(ws);
    switch (msg.t) {
      case 'create': {
        // Întâi verificăm tot și abia apoi îl scoatem din camera în care e: un refuz nu are voie să-l lase pe dinafară.
        // Dacă iese, camera lui de lobby (unde e singur) dispare, deci nu se mai numără la limite.
        const vanishing = room && !room.started && room.members === 1 ? room : null;
        if (this.rooms.size - (vanishing ? 1 : 0) >= this.limits.maxRooms) {
          return send(ws, { t: 'error', message: 'The server is full, try again later.' });
        }
        // Fără loc pentru încă un meci: spunem de acum, nu abia când apasă Start.
        const token = validToken(msg.token);
        const leaving = this.leftBehind(ws, token);
        const busy = this.busyReason(leaving) ?? this.tooManyGames(ws, leaving);
        if (busy) return send(ws, { t: 'error', message: busy });
        const ip = this.ipOf.get(ws) ?? 'unknown';
        let mine = 0;
        for (const r of this.rooms.values()) if (r !== vanishing && r.creatorIp === ip) mine++;
        if (mine >= this.limits.maxRoomsPerIp) {
          return send(ws, { t: 'error', message: 'Your network already has too many open rooms. Join one of them, or try again in a few minutes.' });
        }
        if (this.entersTooOften(ws)) return;
        this.leaveRoom(ws);
        const created = new Room(randomUUID(), this.limits);
        created.creatorIp = ip;
        this.rooms.set(created.id, created);
        this.enter(ws, created, msg.name, token);
        return;
      }
      case 'join': {
        const target = isRoomId(msg.room) ? this.rooms.get(msg.room.toLowerCase()) : undefined;
        if (!target) return send(ws, { t: 'error', message: 'No room with this code: it may have closed. Check the code, or create a new room.' });
        // E deja în ea. Altfel, cu alt token, ar lua mai multe locuri, iar la plecare s-ar elibera doar unul: camera n-ar mai
        // dispărea niciodată.
        if (room === target) return;
        // La fel: dacă nu poate intra în camera cerută, rămâne unde era.
        const problem = target.joinProblem(validToken(msg.token));
        if (problem) return send(ws, { t: 'error', message: problem });
        if (this.entersTooOften(ws)) return;
        this.leaveRoom(ws);
        this.enter(ws, target, msg.name, msg.token);
        return;
      }
      case 'leave':
        return this.leaveRoom(ws);
      case 'civ':
        if (msg.civ === null || isCivId(msg.civ)) room?.setCiv(ws, msg.civ);
        return;
      case 'start': {
        if (!room?.canStart(ws)) return;
        // Între timp s-ar fi putut ocupa locurile (de ex. altă cameră a pornit înaintea noastră): camera rămâne deschisă.
        const leaving = this.leftBehind(ws, room.slots[room.host]!.token);
        const busy = this.busyReason(leaving) ?? this.tooManyGames(ws, leaving);
        if (busy) return send(ws, { t: 'error', message: busy });
        for (const old of leaving) this.abandonGame(old);
        room.starterIp = this.ipOf.get(ws) ?? 'unknown';
        return room.start(ws);
      }
      case 'rematch':
        return room?.rematch(ws);
      case 'buy':
      case 'rebuild':
      case 'reinforce':
      case 'wrath':
      case 'hero':
      case 'formation':
        return room?.command(ws, msg);
    }
  }

  /** Câte intrări în camere s-au făcut de la fiecare adresă IP în minutul început la `entersSince`. */
  private readonly enters = new Map<string, number>();
  private entersSince = Date.now();

  /** True (și îi spune jucătorului) dacă de la adresa lui se intră în camere mult prea des. */
  private entersTooOften(ws: WebSocket): boolean {
    if (Date.now() - this.entersSince >= 60_000) {
      this.enters.clear();
      this.entersSince = Date.now();
    }
    const ip = this.ipOf.get(ws) ?? 'unknown';
    countIp(this.enters, ip, 1);
    if (this.enters.get(ip)! <= this.limits.entersPerMinute) return false;
    send(ws, { t: 'error', message: 'You are changing rooms too quickly. Try again in a minute.' });
    return true;
  }

  private enter(ws: WebSocket, room: Room, name: unknown, token: unknown): void {
    const slot = room.join(ws, cleanName(name), validToken(token));
    if (typeof slot === 'string') return send(ws, { t: 'error', message: slot });
    this.roomOf.set(ws, room);
    if (room.started) room.sendStart(slot);
    else room.broadcastLobby();
  }

  /** `dropped`: i s-a închis conexiunea, fără să fi cerut să iasă. */
  private leaveRoom(ws: WebSocket, dropped = false): void {
    const room = this.roomOf.get(ws);
    if (!room) return;
    this.roomOf.delete(ws);
    room.leave(ws, dropped);
    // O cameră de lobby rămasă goală dispare pe loc (nu mai ocupă un loc din limite).
    if (!room.started && room.members === 0) this.rooms.delete(room.id);
  }
}
