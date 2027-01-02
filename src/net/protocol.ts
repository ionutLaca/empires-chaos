// Mesajele schimbate între browser și serverul de multiplayer, plus „fotografia” stării meciului
// pe care serverul o trimite de 9 ori pe secundă. Fișierul e folosit și de server, și de client.

import { CIV_BY_ID, UNIT_KINDS, type CivId, type HeroIndex } from '../game/civs';
import { UPGRADE_BY_ID, type CastleLevels, type UpgradeId } from '../game/economy';
import { FORMATION_PICKS, type FormationId, type FormationPick } from '../game/formations';
import type { Building, FormationChoice, HeroState, PlayerStats, SimEvent, Simulation, SpellCast, StatsSample } from '../game/sim';

/** Câți jucători are un meci. */
export const ROOM_SIZE = 4;
/** Calea pe care ascultă serverul conexiunile WebSocket. */
export const MP_PATH = '/mp';
/**
 * Versiunea mesajelor, pusă de pagină la sfârșitul adresei. Crește numărul când schimbi mesajele, UNIT_KINDS (tipul
 * unei unități se trimite ca număr din listă) sau PACE (config.ts): un tab deschis dinainte de publicare ar desena alte
 * unități decât cele trimise ori ar merge în alt ritm, așa că serverul îl roagă să reîncarce pagina.
 */
export const MP_VERSION = '?v=10';
/** La câți pași de simulare (1/30 s de joc) trimite serverul o stare nouă: 2 = de 9 ori pe secundă, cu PACE din config.ts. */
export const SNAPSHOT_EVERY = 2;
/** La câte secunde (din timpul jocului) se trimit și statisticile jucătorilor (pentru grafice, ecranul final și „i”-ul specialității). */
export const STATS_EVERY = 1;
export const NAME_MAX = 20;

/**
 * Coduri cu care serverul închide o conexiune (4000–4999 sunt lăsate de WebSocket pentru aplicații).
 * Motivul, scris pentru jucător, vine odată cu codul.
 */
export const CLOSE_OTHER_TAB = 4000;
/** Meciul din cameră a dat de o eroare și camera a fost închisă: nu are rost să reintri în ea. */
export const CLOSE_ROOM_ERROR = 4001;
/** Prea multe conexiuni (de la aceeași adresă sau în total): serverul e ocupat. */
export const CLOSE_BUSY = 4002;
/** Clientul a trimis mult prea multe mesaje. */
export const CLOSE_FLOOD = 4003;
/** Pagina și serverul au versiuni diferite ale mesajelor (vezi MP_VERSION). */
export const CLOSE_OUTDATED = 4004;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRoomId = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

/** Numele poziției pe hartă (0 = sus, 1 = dreapta, 2 = jos, 3 = stânga). */
export const SLOT_NAMES = ['North', 'East', 'South', 'West'];

// ------------------------------------------------------------------ mesaje

/** Un loc din cameră: un om (conectat sau nu) sau gol (null = îl joacă AI-ul). */
export interface LobbySlot {
  name: string;
  civ: CivId | null;
  connected: boolean;
  /** E încă pe ecranul de final al meciului dinainte (n-a apăsat „Rematch”). */
  results: boolean;
}

export type ClientMsg =
  /** `token` e un identificator păstrat de browser, ca jucătorul să-și recapete locul dacă se reconectează. */
  | { t: 'create'; name: string; token: string }
  | { t: 'join'; room: string; name: string; token: string }
  | { t: 'civ'; civ: CivId | null }
  | { t: 'start' }
  | { t: 'leave' }
  /** De pe ecranul de final, înapoi în camera în care a jucat; dacă revanșa a pornit deja, direct în ea. */
  | { t: 'rematch' }
  /** `lane`: baraca la care cumpără (baza spre care duce culoarul ei); lipsește la upgrade-urile castelului. */
  | { t: 'buy'; id: UpgradeId; lane?: number }
  /** Reclădește baraca distrusă de pe culoarul spre baza `lane`. */
  | { t: 'rebuild'; lane: number }
  | { t: 'reinforce' }
  /** Abilitatea castelului („Castle Wrath”). */
  | { t: 'wrath' }
  /** Cumpără eroul `hero` (0 sau 1, din civ.heroes) și îl trimite pe culoarul spre baza `lane`. */
  | { t: 'hero'; lane: number; hero: HeroIndex }
  /** Alegerea de la evenimentul formațiilor: o formație sau aurul. */
  | { t: 'formation'; pick: FormationPick };

export type ServerMsg =
  /** `started`: revanșa a pornit fără cel care primește mesajul, pentru că e încă la rezultatele meciului dinainte. */
  | { t: 'lobby'; room: string; you: number; host: number; started: boolean; slots: (LobbySlot | null)[] }
  | { t: 'error'; message: string }
  | { t: 'start'; room: string; you: number; civs: CivId[]; humans: number[]; names: (string | null)[]; history: StatsSample[]; snap: Snapshot }
  | Snapshot;

// ------------------------------------------------------------------ starea meciului

/** Unul dintre cei doi eroi ai unui jucător (vezi HeroState din sim.ts). */
export interface HeroSnap {
  /** Când poate fi cumpărat din nou cu prețul obișnuit (timpul jocului). Doar la jucătorul lui (vezi snapshotFor). */
  ready?: number;
  /** De câte ori a fost cumpărat. */
  bought: number;
  level: number;
  /** Experiența spre nivelul următor, în puncte întregi, cum se și afișează. Doar la jucătorul lui. */
  xp?: number;
}

const heroSnap = (h: HeroState): HeroSnap => ({ ready: r2(h.readyAt), bought: h.bought, level: h.level, xp: Math.floor(h.xp) });

export interface PlayerSnap {
  gold: number;
  /** Upgrade-urile castelului (cele ale barăcilor sunt în `barracks`). */
  levels: CastleLevels;
  kills: number;
  lost: number;
  reinf: number;
  /**
   * Când pot fi folosite din nou Castle Wrath și Reinforcements (timpul jocului). Le primește doar jucătorul lor, la fel
   * ca așteptarea și experiența eroilor (vezi snapshotFor).
   */
  wrath?: number;
  reinfReady?: number;
  /** Cei doi eroi, în ordinea din civ.heroes. */
  heroes: [HeroSnap, HeroSnap];
  /** Nivelul monumentului (0 = nu are). */
  monument: number;
  /** Formația aleasă la evenimentul formațiilor (null = fără). */
  formation: FormationId | null;
  /** Lipsesc din majoritatea stărilor (vezi STATS_EVERY): browserul le păstrează pe ultimele primite. */
  stats?: PlayerStats;
  human: boolean;
  /** Omul de pe această poziție e conectat acum (false: a ieșit și joacă AI-ul în locul lui). */
  online: boolean;
  place: number | null;
  elim: number | null;
  /** Castelul: [hp, maxHp, viu 1/0]. */
  castle: [number, number, number];
  /** Turnurile, în aceeași formă ca la castel. */
  towers: [number, number, number][];
  /** Barăcile, la fel ca turnurile, apoi ce au doar ele (vezi BarracksSnap). */
  barracks: BarracksSnap[];
}

/**
 * O baracă: [hp, maxHp, în picioare 1/0, nivelul de tier, nivelul de Conscription]. Una distrusă are în plus: când se
 * termină reclădirea ei (timpul jocului; -1 = nu se reclădește) și câte valuri la rând n-au mai plecat pe culoarul ei.
 */
export type BarracksSnap = [hp: number, maxHp: number, alive: number, tier: number, levy: number, rebuiltAt?: number, wavesMissed?: number];

/** Evenimentul formațiilor, cum îl vede un jucător: `hidden` = altcineva a ales, dar nu se spune ce (vezi snapshotFor). */
export type ChoiceSnap = Omit<FormationChoice, 'picks'> & { picks: (FormationPick | 'hidden' | null)[] };

export interface Snapshot {
  t: 'snap';
  time: number;
  wave: number;
  next: number;
  winner: number | null;
  /** Evenimentul formațiilor, cât timp jucătorii aleg (jocul stă pe loc); null în rest. */
  choice: ChoiceSnap | null;
  players: PlayerSnap[];
  /** Unitățile, câte UNIT_FIELDS numere la rând (vezi encodeSnapshot). */
  units: number[];
  /** Proiectilele, câte PROJ_FIELDS numere la rând. */
  proj: number[];
  /**
   * Vrăjile folosite de preoți de la starea trimisă înainte: [preotul, ținta, ținta, ...] (vezi SpellCast).
   * O unitate e id-ul ei, o clădire un număr negativ (vezi buildingAt). Lipsește dacă nu e nicio vrajă.
   */
  casts?: number[][];
  /** Au căzut castelele tuturor oamenilor din meci: oricine poate cere revanșa fără să aștepte finalul. Altfel lipsește. */
  rematch?: boolean;
  /** Evenimentele noi de la starea trimisă înainte. */
  events: SimEvent[];
  /** „Fotografiile” noi pentru grafice (`sim.history`) de la starea trimisă înainte. */
  history: StatsSample[];
}

export const UNIT_FIELDS = 9;
export const PROJ_FIELDS = 10;

/** Ce fel de țintă are un proiectil, ca număr (poziția în listă): o unitate sau un fel de clădire. */
export const TARGET_TYPES: ('unit' | Building['type'])[] = ['unit', 'castle', 'tower', 'barracks'];

/** Zecimale reduse: mesajele sunt mult mai mici, iar diferența nu se vede. */
const r1 = (n: number) => Math.round(n * 10) / 10;
/** Timpii (cooldown-uri) cu două zecimale, nu „243.39999999999216”. */
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Toate clădirile meciului, mereu în aceeași ordine (și cele căzute rămân în listă). */
const buildings = (sim: Simulation): Building[] => sim.players.flatMap((p) => [p.castle, ...p.towers, ...p.barracks]);

/** Clădirea trimisă ca -1 (prima din listă), -2 (a doua) și așa mai departe. */
export const buildingAt = (sim: Simulation, ref: number): Building => buildings(sim)[-1 - ref];

/**
 * `withStats`: false lasă statisticile afară (sunt cea mai mare parte din datele jucătorilor și se schimbă rar).
 * `casts`: vrăjile preoților de la starea trimisă înainte (cineva care abia intră în meci nu are nevoie de ele).
 */
export function encodeSnapshot(
  sim: Simulation,
  online: boolean[],
  events: SimEvent[],
  history: StatsSample[],
  withStats = true,
  casts: SpellCast[] = [],
): Snapshot {
  const units: number[] = [];
  for (const u of sim.units) {
    if (!u.alive) continue;
    const t = u.target;
    // id, owner, tip, x, y, viață, atacă acum (1/0), ținta x, ținta y (NaN nu există în JSON, deci -1 = fără țintă)
    units.push(u.id, u.owner, UNIT_KINDS.indexOf(u.kind), r1(u.x), r1(u.y), r1(u.hp), u.attackFlash > 0 ? 1 : 0, t ? r1(t.x) : -1, t ? r1(t.y) : -1);
  }
  const castRefs = casts.map((c) => [c.priest.id, ...c.targets.map((t) => (t.isBuilding ? -1 - buildings(sim).indexOf(t) : t.id))]);
  const proj: number[] = [];
  for (const p of sim.projectiles) {
    if (!p.alive) continue;
    const t = p.target;
    const targetType = TARGET_TYPES.indexOf(t.isBuilding ? t.type : 'unit');
    const source = p.source === 'unit' ? 0 : p.source === 'castle' ? 1 : 2;
    proj.push(p.id, r1(p.x), r1(p.y), r1(p.originX), r1(p.originY), r1(t.x), r1(t.y), targetType, p.visual === 'stone' ? 1 : 0, source);
  }
  return {
    t: 'snap',
    time: r2(sim.time),
    wave: sim.wave,
    next: sim.nextWaveAt,
    winner: sim.winner,
    choice: sim.formationChoice && { ...sim.formationChoice, picks: [...sim.formationChoice.picks] },
    players: sim.players.map((p) => ({
      gold: r1(p.gold),
      levels: { ...p.levels },
      kills: p.kills,
      lost: p.unitsLost,
      reinf: p.reinforcements,
      reinfReady: r2(p.reinforceReadyAt),
      wrath: r2(p.wrathReadyAt),
      heroes: [heroSnap(p.heroes[0]), heroSnap(p.heroes[1])],
      monument: p.monument,
      formation: p.formation,
      ...(withStats ? { stats: { ...p.stats, unitsTrained: { ...p.stats.unitsTrained } } } : {}),
      human: p.isHuman,
      online: online[p.slot] ?? false,
      place: p.place,
      elim: p.eliminatedAt,
      castle: [r1(p.castle.hp), p.castle.maxHp, p.castle.alive ? 1 : 0],
      towers: p.towers.map((t): [number, number, number] => [r1(t.hp), t.maxHp, t.alive ? 1 : 0]),
      barracks: p.barracks.map((b): BarracksSnap => {
        const { tier, levy } = b.levels;
        return b.alive ? [r1(b.hp), b.maxHp, 1, tier, levy] : [0, b.maxHp, 0, tier, levy, b.rebuiltAt === null ? -1 : r2(b.rebuiltAt), b.wavesMissed];
      }),
    })),
    units,
    proj,
    ...(castRefs.length > 0 ? { casts: castRefs } : {}),
    events,
    history,
  };
}

/**
 * Starea pe care o primește jucătorul `slot`, fără reîncărcările și experiența eroului celorlalți și fără ce formație au
 * ales cât încă se alege: ecranul nu le arată, dar un browser modificat le-ar putea citi din mesaj.
 */
const hiddenHero = ({ bought, level }: HeroSnap): HeroSnap => ({ bought, level });

export function snapshotFor(snap: Snapshot, slot: number): Snapshot {
  return {
    ...snap,
    choice: snap.choice && { ...snap.choice, picks: snap.choice.picks.map((pick, i) => (pick === null || i === slot ? pick : 'hidden')) },
    players: snap.players.map((p, i) => {
      if (i === slot) return p;
      const { wrath, reinfReady, ...seen } = p;
      // Despre eroii celorlalți: doar de câte ori au fost cumpărați și nivelul (cele din lista jucătorilor).
      return { ...seen, heroes: [hiddenHero(p.heroes[0]), hiddenHero(p.heroes[1])] };
    }),
  };
}

/**
 * Copiază în simularea din browser tot ce nu ține de poziții: aur, upgrade-uri, viața clădirilor, statistici.
 * (Pozițiile unităților și ale proiectilelor le calculează NetMatch, interpolând între două stări.)
 */
export function applyPlayers(sim: Simulation, snap: Snapshot): void {
  sim.wave = snap.wave;
  sim.nextWaveAt = snap.next;
  sim.winner = snap.winner;
  // `hidden` apare doar la ceilalți, iar despre ei interfața întreabă doar dacă au ales.
  sim.formationChoice = snap.choice as FormationChoice | null;
  snap.players.forEach((ps, slot) => {
    const p = sim.players[slot];
    p.gold = ps.gold;
    Object.assign(p.levels, ps.levels);
    p.kills = ps.kills;
    p.unitsLost = ps.lost;
    p.reinforcements = ps.reinf;
    p.reinforceReadyAt = ps.reinfReady ?? p.reinforceReadyAt;
    p.wrathReadyAt = ps.wrath ?? p.wrathReadyAt;
    ps.heroes.forEach((h, i) => {
      const mine = p.heroes[i];
      Object.assign(mine, { readyAt: h.ready ?? mine.readyAt, bought: h.bought, level: h.level, xp: h.xp ?? mine.xp });
    });
    p.monument = ps.monument;
    p.formation = ps.formation;
    if (ps.stats) p.stats = ps.stats;
    p.isHuman = ps.human;
    p.place = ps.place;
    p.eliminatedAt = ps.elim;
    [p.castle.hp, p.castle.maxHp] = ps.castle;
    p.castle.alive = ps.castle[2] === 1;
    ps.towers.forEach(([hp, maxHp, alive], i) => {
      const t = p.towers[i];
      t.hp = hp;
      t.maxHp = maxHp;
      t.alive = alive === 1;
    });
    ps.barracks.forEach(([hp, maxHp, alive, tier, levy, rebuiltAt = -1, wavesMissed = 0], i) => {
      Object.assign(p.barracks[i], { hp, maxHp, alive: alive === 1, levels: { tier, levy }, rebuiltAt: rebuiltAt < 0 ? null : rebuiltAt, wavesMissed });
    });
  });
  sim.history.push(...snap.history);
}

// ------------------------------------------------------------------ starea meciului, în binar

/*
 * Stările meciului (de 9 ori pe secundă, la fiecare jucător) sunt aproape tot traficul serverului, iar Render
 * are o limită de trafic pe planul gratuit. Așa că le trimitem în binar, nu ca text JSON:
 *   u32 lungimea antetului, antetul (JSON: tot în afară de unități și proiectile),
 *   u16 câte unități, apoi câte 17 octeți: u32 id, u8 (owner<<4 | tip<<1 | atacă), i16 x, i16 y, f32 viață, i16 ținta x, i16 ținta y
 *   u16 câte proiectile, apoi câte 17 octeți: u32 id, i16 x, y, originea x, y, ținta x, y, u8 (ținta<<3 | piatră<<2 | sursa)
 * Pozițiile sunt în zecimi (i16 × 0,1 = ±3276), exact cât rotunjea r1() și înainte. Ținta lipsă = NO_TARGET.
 * O unitate ia ~17 octeți în loc de ~36 de caractere în JSON. Celelalte mesaje (camera, startul) rămân JSON.
 */
const UNIT_BYTES = 17;
const PROJ_BYTES = 17;
const NO_TARGET = -32768;
const q = (n: number) => Math.max(-32767, Math.min(32767, Math.round(n * 10)));

/** `moving`: partea cu unitățile și proiectilele, la fel pentru toți jucătorii; dată de afară, se face o singură dată. */
export function packSnapshot(snap: Snapshot, moving = packMoving(snap)): Uint8Array {
  const { units, proj, ...rest } = snap;
  const head = new TextEncoder().encode(JSON.stringify(rest));
  const buf = new Uint8Array(4 + head.length + moving.length);
  new DataView(buf.buffer).setUint32(0, head.length);
  buf.set(head, 4);
  buf.set(moving, 4 + head.length);
  return buf;
}

export function packMoving({ units, proj }: Snapshot): Uint8Array {
  const nUnits = units.length / UNIT_FIELDS;
  const nProj = proj.length / PROJ_FIELDS;
  const buf = new Uint8Array(2 + nUnits * UNIT_BYTES + 2 + nProj * PROJ_BYTES);
  const v = new DataView(buf.buffer);
  v.setUint16(0, nUnits);
  let o = 2;
  for (let i = 0; i < units.length; i += UNIT_FIELDS) {
    const [id, owner, kind, x, y, hp, flash, tx, ty] = units.slice(i, i + UNIT_FIELDS);
    v.setUint32(o, id);
    // Tipul unității are 3 biți: încap cel mult 8 tipuri în UNIT_KINDS (azi 7, cu al doilea erou).
    v.setUint8(o + 4, (owner << 4) | (kind << 1) | (flash ? 1 : 0));
    v.setInt16(o + 5, q(x));
    v.setInt16(o + 7, q(y));
    v.setFloat32(o + 9, hp);
    v.setInt16(o + 13, tx === -1 ? NO_TARGET : q(tx));
    v.setInt16(o + 15, ty === -1 ? NO_TARGET : q(ty));
    o += UNIT_BYTES;
  }
  v.setUint16(o, nProj);
  o += 2;
  for (let i = 0; i < proj.length; i += PROJ_FIELDS) {
    const [id, x, y, ox, oy, tx, ty, targetType, stone, source] = proj.slice(i, i + PROJ_FIELDS);
    v.setUint32(o, id);
    [x, y, ox, oy, tx, ty].forEach((n, k) => v.setInt16(o + 4 + k * 2, q(n)));
    v.setUint8(o + 16, (targetType << 3) | (stone << 2) | source);
    o += PROJ_BYTES;
  }
  return buf;
}

export function unpackSnapshot(data: ArrayBuffer | Uint8Array): Snapshot {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const headLen = v.getUint32(0);
  const rest = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + headLen))) as Omit<Snapshot, 'units' | 'proj'>;
  let o = 4 + headLen;
  const dq = (n: number) => n / 10;
  const units: number[] = [];
  const nUnits = v.getUint16(o);
  o += 2;
  for (let i = 0; i < nUnits; i++, o += UNIT_BYTES) {
    const bits = v.getUint8(o + 4);
    const tx = v.getInt16(o + 13);
    const ty = v.getInt16(o + 15);
    units.push(
      v.getUint32(o), bits >> 4, (bits >> 1) & 7, dq(v.getInt16(o + 5)), dq(v.getInt16(o + 7)), r1(v.getFloat32(o + 9)), bits & 1,
      tx === NO_TARGET ? -1 : dq(tx), ty === NO_TARGET ? -1 : dq(ty),
    );
  }
  const proj: number[] = [];
  const nProj = v.getUint16(o);
  o += 2;
  for (let i = 0; i < nProj; i++, o += PROJ_BYTES) {
    const bits = v.getUint8(o + 16);
    proj.push(v.getUint32(o));
    for (let k = 0; k < 6; k++) proj.push(dq(v.getInt16(o + 4 + k * 2)));
    proj.push(bits >> 3, (bits >> 2) & 1, bits & 3);
  }
  return { ...rest, units, proj };
}

/** Citește un mesaj de la server: stările meciului vin în binar, restul ca text JSON. */
export function readServerMsg(data: string | ArrayBuffer | Uint8Array): ServerMsg {
  return typeof data === 'string' ? (JSON.parse(data) as ServerMsg) : unpackSnapshot(data);
}

// ------------------------------------------------------------------ verificarea mesajelor de la clienți

/**
 * Caractere scoase din nume: de control, `<` și `>`, plus cele invizibile sau care întorc sensul textului
 * (cu ele cineva ar putea apărea cu un nume gol sau cu numele altcuiva scris „pe dos”).
 */
const NAME_STRIP = /[\u0000-\u001f\u007f-\u009f<>\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** Curăță numele introdus de jucător (fără caractere de control sau invizibile, lungime limitată). */
export function cleanName(name: unknown): string {
  const s = typeof name === 'string' ? name.replace(NAME_STRIP, '').trim().slice(0, NAME_MAX) : '';
  return s || 'Player';
}

// Object.hasOwn și nu `in`: `'toString' in obiect` e adevărat pentru orice obiect JavaScript,
// iar un mesaj cu un astfel de nume ajungea în simulare și oprea tot serverul.
export const isCivId = (c: unknown): c is CivId =>
  typeof c === 'string' && Object.hasOwn(CIV_BY_ID, c) && !CIV_BY_ID[c as CivId].testOnly;

export const isUpgradeId = (id: unknown): id is UpgradeId => typeof id === 'string' && Object.hasOwn(UPGRADE_BY_ID, id);

export const isFormationPick = (p: unknown): p is FormationPick => typeof p === 'string' && (FORMATION_PICKS as string[]).includes(p);
