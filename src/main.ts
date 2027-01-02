import './style.css';
import { ACTION_NAMES } from './game/ai';
import { CIVS, HERO_INDEXES, MAX_UNIT_HP, PLAYABLE_CIVS, describeSpell, pickCivs, type CivDef, type CivId, type HeroIndex } from './game/civs';
import { BARRACKS, HUMAN_SLOT, MONUMENT } from './game/config';
import { CLASS_NAMES, COUNTER_RULES } from './game/counters';
import { HERO, HERO_LEVELS, heroDamageFactor, heroHpFactor, heroPower, heroPrice, heroRespawnTime, heroXpToNext, type HeroDef } from './game/heroes';
import { infoBody, infoIcon, initInfoTips, refreshInfoTip } from './infoTip';
import { FORMATIONS, FORMATION_IDS, type FormationPick } from './game/formations';
import { ECONOMY } from './game/economy';
import { specialtySummary } from './game/specialties';
import { Simulation, type PlayerState, type SimEvent } from './game/sim';
import { MatchController, type MatchLike } from './match';
import { MpClient, playerToken } from './net/client';
import { NetMatch } from './net/netMatch';
import { laneName, lanesLeftToRight } from './game/map';
import { NAME_MAX, ROOM_SIZE, SLOT_NAMES, isRoomId, type ClientMsg, type LobbySlot, type ServerMsg } from './net/protocol';
import { $, isOff, setOff, setText, showWindow } from './dom';
import { FORTRESS_KEYS, FortressPanel, type FortressBuilding } from './fortress';
import { fmtTime, renderStats } from './stats';
import { CASTLE_ICON } from './render3d/camera';
import { preloadModels } from './render3d/models/library';
import { Renderer3D } from './render3d/Renderer3D';
import { AudioEngine } from './audio/audio';
import { initSettings, loadGraphics } from './settings';
import { applyPendingUpdate, initPwa } from './pwa';
import type { DebugPanel } from './debug/debugPanel';

let selectedCiv: CivId | null = null;
let renderer: Renderer3D | null = null;
/** Panoul cetății (castelul și barăcile), pentru jucătorul din acest browser; null în modul spectator. */
let fortress: FortressPanel | null = null;
let match: MatchLike | null = null;
/** Meciul curent, dacă e de multiplayer (aceeași valoare ca `match`). */
let net: NetMatch | null = null;
let hudTimer: number | undefined;
let log: string[] = [];
/** Jucătorul a pierdut, dar a ales să privească în continuare. */
let spectating = false;
/** Modul spectator: patru calculatoare joacă între ele, fără jucător uman. */
let watchOnly = false;

// ------------------------------------------------------------------ sunet, setări, debug, offline

const audio = new AudioEngine();
const graphics = loadGraphics();
/** Panoul de debug și test: cu `?debug` în adresă (și mereu în `npm run dev`, din Settings). */
const DEBUG_URL = new URLSearchParams(location.search).has('debug');
let debugPanel: DebugPanel | null = null;
async function openDebug(): Promise<void> {
  if (debugPanel) return;
  // Încărcat separat, doar la cerere: jucătorii obișnuiți nu descarcă panoul.
  const { DebugPanel } = await import('./debug/debugPanel');
  debugPanel ??= new DebugPanel({ match: () => match, renderer: () => renderer, online: () => !!net, audio });
}
/** Ca la statistici: în singleplayer, jocul stă pe pauză cât e deschisă fereastra Settings. */
let settingsPause: boolean | null = null;
const settings = initSettings({
  audio,
  graphics,
  onOpen: () => {
    if (!match || net || match.sim.isOver) return;
    settingsPause = match.paused;
    match.paused = true;
    updateSpeedButtons();
  },
  onClose: () => {
    if (settingsPause === null) return;
    if (match) match.paused = settingsPause;
    settingsPause = null;
    updateSpeedButtons();
  },
  onMute: (muted) => {
    updateSoundButton();
    if (match) pushLog(`${fmtTime(match.sim.time)} – Sound ${muted ? 'off' : 'on'}.`);
  },
  onGraphics: (what) => {
    if (what === 'models') {
      if (graphics.models) preloadModels();
      // Întâi formele simple, și când era deja aleasă grafica realistă: modelele care au lipsit se cer din nou.
      renderer?.setDetailed(false);
    }
    applyGraphics();
    // Pe telefon, butonul Settings e sub panou, departe de hartă: după ce închizi fereastra, se vede ce s-a schimbat.
    if (match) window.scrollTo(0, 0);
  },
  openDebug: DEBUG_URL || import.meta.env.DEV ? () => void openDebug() : null,
});
/** Pune alegerile din Settings pe scena meciului de acum. */
function applyGraphics(): void {
  if (!renderer) return;
  renderer.effects.enabled = graphics.effects;
  renderer.setDetailed(graphics.models);
}
// Modelele se descarcă din meniu, ca primul meci să le aibă deja.
if (graphics.models) preloadModels();

// Cât rulează un meci (și pe ecranul lui de final) sau ești în ecranul de multiplayer / lobby, o versiune nouă
// nu reîncarcă pagina: se aplică la întoarcerea în meniu.
/** Butonul 🔊 / 🔇 de sus din panoul meciului arată dacă sunetul e pornit. */
function updateSoundButton(): void {
  const b = $('hud-sound');
  b.textContent = audio.settings.muted ? '🔇' : '🔊';
  b.setAttribute('aria-pressed', String(audio.settings.muted));
  b.title = audio.settings.muted ? 'Sound is off (key M)' : 'Sound is on (key M)';
}
updateSoundButton();
$('hud-sound').addEventListener('click', () => settings.toggleMute());

initPwa(() => match !== null || !$('mp').classList.contains('hidden'));
if (DEBUG_URL) void openDebug();

// ------------------------------------------------------------------ meniu

/**
 * Civilizația de test (Atlanteans) nu apare în meniu. Rămâne în joc pentru verificări rapide:
 * se vede doar cu `?test` în adresă (de ex. http://localhost:5173/?test).
 */
const SHOW_TEST_CIV = new URLSearchParams(location.search).has('test');

/** Specialitatea unui imperiu, pe cardul lui din meniu și în camera de multiplayer; la „i” stau trupele și eroul. */
function specialtyText(civ: CivDef): HTMLElement {
  const { name } = civ.specialty!;
  const p = document.createElement('p');
  p.className = 'specialty';
  p.style.setProperty('--civ', civ.css);
  p.innerHTML = `<span><b>${escHtml(name)}</b>:&nbsp;${escHtml(specialtySummary(civ))}</span>`;
  // Specialitatea e deja pe card; „i”-ul nu o repetă mai amănunțit. Aici sunt doar trupele, cu clasa,
  // vraja preotului și eroul cu aura și abilitățile lui (textele vin din heroes.ts, nu sunt inventate aici).
  const u = civ.units;
  const hero = (h: HeroDef) =>
    `<b>${escHtml(h.name)}</b>, ${escHtml(h.title)} (${CLASS_NAMES[h.stats.unitClass].toLowerCase()}). ` +
    `${escHtml(h.aura.name)} aura: ${escHtml(h.aura.description)}. ` +
    h.abilities.map((a) => `${escHtml(a.name)}: ${escHtml(a.description)}`).join('. ') +
    '.';
  const troops =
    `<b>Troops:</b> ${escHtml(u.melee.name)} (${CLASS_NAMES[u.melee.unitClass]}), ` +
    `${escHtml(u.ranged.name)} (${CLASS_NAMES[u.ranged.unitClass]}), ` +
    `${escHtml(u.priest.name)} (priest: ${escHtml(u.priest.spell!.name)} — ${escHtml(describeSpell(u.priest))}), ` +
    `Tier 2 ${escHtml(u.heavy.name)} (${CLASS_NAMES[u.heavy.unitClass]}), ` +
    `Tier 3 ${escHtml(u.siege.name)} (${CLASS_NAMES[u.siege.unitClass]}).` +
    `<br><br><b>Heroes:</b><br>` +
    civ.heroes.map(hero).join('<br>');
  p.append(infoIcon(troops, `${civ.name} troops and heroes`));
  return p;
}

/** Butonul de start spune ce lipsește cât timp n-ai ales un imperiu; alegerea rămâne și după un meci. */
function updateStartButton(): void {
  const start = $<HTMLButtonElement>('btn-start');
  start.disabled = !selectedCiv;
  start.textContent = selectedCiv ? 'Start game' : 'Choose your empire';
}

function renderMenu(): void {
  const cards = $('civ-cards');
  cards.innerHTML = '';
  for (const civ of SHOW_TEST_CIV ? CIVS : PLAYABLE_CIVS) {
    // Cardul nu e un <button> mare cu „i”-ul înăuntru (buton în buton): e un articol, iar alegerea o face
    // butonul transparent întins peste tot cardul (.civ-pick). „i”-ul stă deasupra lui și rămâne apăsabil separat.
    const card = document.createElement('article');
    card.className = civ.testOnly ? 'civ-card test' : 'civ-card';
    card.style.setProperty('--civ', civ.css);
    card.innerHTML = `
      <h3>${escHtml(civ.name)}${civ.testOnly ? ' <span class="badge">TEST</span>' : ''}</h3>
      <span class="check-badge" aria-hidden="true">✓</span>
      <p class="bonus">${escHtml(civ.bonus)}</p>`;
    if (civ.specialty) card.querySelector('.bonus')!.before(specialtyText(civ));
    const pick = document.createElement('button');
    pick.className = 'civ-pick';
    pick.setAttribute('aria-pressed', 'false');
    pick.setAttribute('aria-label', `Choose the ${civ.name}`);
    pick.addEventListener('click', () => {
      selectedCiv = civ.id;
      cards.querySelectorAll('.civ-card').forEach((c) => {
        c.classList.toggle('selected', c === card);
        c.querySelector('.civ-pick')!.setAttribute('aria-pressed', String(c === card));
      });
      updateStartButton();
    });
    card.appendChild(pick);
    cards.appendChild(card);
  }
  updateStartButton();
}

function showMenu(): void {
  stopMatch();
  // O versiune nouă a jocului, apărută cât jucai, se încarcă acum (nu în mijlocul meciului).
  applyPendingUpdate();
  leaveRoom();
  $('overlay').classList.add('hidden');
  $('play').classList.add('hidden');
  $('mp').classList.add('hidden');
  $('menu').classList.remove('hidden');
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ meci

/** Pornește un meci; fără civilizație (null), e modul spectator: patru calculatoare între ele. */
function startMatch(civId: CivId | null): void {
  stopMatch();
  const seed = Date.now() >>> 0;
  const chosen: (CivId | null)[] = [null, null, null, null];
  chosen[HUMAN_SLOT] = civId;

  watchOnly = civId === null;
  const humanSlot = watchOnly ? -1 : HUMAN_SLOT;
  showMatch(new MatchController(new Simulation({ civs: pickCivs(chosen, seed), humanSlot, seed }), humanSlot));
}

/** Afișează un meci (local sau de multiplayer) și pornește grafica și HUD-ul. */
function showMatch(m: MatchLike): void {
  match = m;
  log = [];
  spectating = false;
  $('hud-economy').classList.toggle('hidden', m.localSlot < 0);
  $('hud-watch').classList.toggle('hidden', !watchOnly);
  $('hud-mp').classList.toggle('hidden', !net);
  document.querySelector('.speed')!.classList.toggle('hidden', !!net);

  $('menu').classList.add('hidden');
  $('mp').classList.add('hidden');
  $('overlay').classList.add('hidden');
  $('play').classList.remove('hidden');
  // Pe telefon meniul e lung și pagina rămâne derulată în jos după click pe „Start game”.
  window.scrollTo(0, 0);

  // Textele din ajutor despre cameră: pentru cine joacă, „acasă” e castelul lui; pentru cine doar privește, piața.
  const playing = m.localSlot >= 0;
  document.querySelectorAll('.play-only').forEach((el) => el.classList.toggle('hidden', !playing));
  document.querySelectorAll('.watch-only').forEach((el) => el.classList.toggle('hidden', playing));
  // Tot acolo, ce face preotul tău: în multiplayer nu ai trecut prin meniul în care scrie asta.
  const priest = me()?.civ.units.priest;
  $('hud-priest').innerHTML = priest ? `<br /><b>Your priest (${escHtml(priest.name)}):</b> ${escHtml(describeSpell(priest))}.` : '';

  // Camera îi arată fiecăruia castelul lui în prim plan. La începutul meciului coboară acolo de la toată harta, ca să
  // vadă și unde sunt ceilalți. Pornește direct pe castel cine reintră într-un meci început, are jocul în alt tab sau
  // și-a setat sistemul pe mișcare redusă.
  const intro =
    playing && m.sim.time === 0 && !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Pe castele: „You” și numele celorlalți oameni (fără „AI”, care s-ar schimba dacă cineva iese).
  renderer = new Renderer3D(
    $('game-container'),
    m,
    (slot) => (slot === m.localSlot ? 'You' : (net?.names[slot] ?? '')),
    intro,
    pickBuilding,
  );
  applyGraphics();
  audio.setBattle(true);
  debugPanel?.attach();
  buildHero();
  buildFortress();
  rematchShown = false;

  setSpeed(1);
  hudTimer = window.setInterval(updateHud, 200);
  updateHud();
}

function stopMatch(): void {
  if (hudTimer !== undefined) window.clearInterval(hudTimer);
  hudTimer = undefined;
  statsPause = null;
  $('formation-modal').classList.add('hidden');
  formationModalWave = null;
  myFormationPick = null;
  renderer?.dispose();
  renderer = null;
  fortress = null;
  $('map-note').hidden = true;
  match = null;
  net = null;
  audio.setBattle(false);
  debugPanel?.attach();
}

/** Jucătorul din acest browser (undefined în modul spectator). */
function me() {
  return match && match.localSlot >= 0 ? match.sim.players[match.localSlot] : undefined;
}

/** Textul de lângă numele civilizației: „You”, iar în multiplayer numele jucătorului (sau „AI”). */
function playerTag(slot: number): string {
  if (match?.localSlot === slot) return 'You';
  if (!net) return '';
  const name = net.names[slot];
  if (!name) return 'AI';
  return net.online[slot] ? name : `${name} · AI while away`;
}

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function setSpeed(speed: number): void {
  // În multiplayer meciul e comun, deci nimeni nu-l poate opri sau grăbi.
  if (!match || net) return;
  if (speed === 0) {
    match.paused = !match.paused;
  } else {
    match.paused = false;
    match.speed = speed;
  }
  updateSpeedButtons();
}

function updateSpeedButtons(): void {
  if (!match) return;
  document.querySelectorAll<HTMLButtonElement>('.speed button').forEach((b) => {
    const s = Number(b.dataset.speed);
    b.classList.toggle('active', s === 0 ? match!.paused : !match!.paused && s === match!.speed);
  });
}

// ------------------------------------------------------------------ HUD

function ordinal(n: number): string {
  return `${n}${['th', 'st', 'nd', 'rd'][n] ?? 'th'}`;
}

function updateHud(): void {
  if (!match) return;
  const sim = match.sim;
  handleEvents(match.takeEvents());
  debugPanel?.attach();

  $('hud-time').textContent = fmtTime(sim.time);
  $('hud-wave').textContent = String(sim.wave);
  $('hud-next').textContent = sim.isOver ? '-' : `${Math.ceil(sim.nextWaveAt - sim.time)}s`;

  const mine = me();
  if (mine) {
    updateAbilities();
    updateHero();
    $('hud-gold').textContent = String(Math.floor(mine.gold));
    $('hud-income').textContent = `+${sim.income(mine.slot).toFixed(1)} / s`;
    updateMonumentHint();
    fortress?.update();
    refreshInfoTip();
    watchTravel();
  }

  $('hud-players').innerHTML = sim.players
    .map((p) => {
      const c = p.castle;
      const hp = Math.round((c.hp / c.maxHp) * 100);
      const regen = sim.castleRegen(p.slot);
      const status = c.alive ? `${Math.ceil(c.hp)} / ${c.maxHp}${regen > 0 ? ` (+${regen}/s)` : ''}` : `Eliminated · ${ordinal(p.place!)} place`;
      const tag = playerTag(p.slot);
      return `
        <div class="player ${c.alive ? '' : 'dead'} ${p.slot === match!.localSlot ? 'me' : ''}" style="--civ:${p.css}">
          <div class="top"><span>${p.name}${tag ? ` (${escHtml(tag)})` : ''}${heroLevels(p)}</span><span>${c.alive ? hp + '%' : '✖'}</span></div>
          ${p.monument > 0 && c.alive ? `<div class="bounty">Victory Monument · units worth +${Math.round((sim.bountyMult(p.slot) - 1) * 100)}% gold</div>` : ''}
          <div class="hpbar"><i style="width:${hp}%"></i></div>
          <div class="meta">Castle: ${status}${c.alive ? `<br>Towers: ${sim.towersAlive(p.slot)} / ${p.towers.length} · Castle ${sim.castleExposed(p.slot) ? 'open to attack' : 'protected'}` : sim.towersAlive(p.slot) > 0 ? `<br>Towers still standing: ${sim.towersAlive(p.slot)} (${ECONOMY.towerBounty} gold each)` : ''}${c.alive ? `<br>Barracks: ${sim.barracksAlive(p.slot)} / ${p.barracks.length} · best Tier ${Math.max(...p.barracks.map((b) => b.levels.tier)) + 1}` : ''}<br>Units: ${sim.unitCount(p.slot)} · Kills: ${p.kills}<br>Attack ${p.levels.attack} · Armor ${p.levels.armor}${p.formation ? ` · ${FORMATIONS[p.formation].name}` : ''}${watchOnly ? aiDetails(p.slot) : ''}</div>
        </div>`;
    })
    .join('');

  $('hud-log').innerHTML = log.map((l) => `<li>${l}</li>`).join('');
  updateFormationModal();
  offerEarlyRematch();
}

// ------------------------------------------------------------------ evenimentul formațiilor

/** Ce am ales în acest browser (în multiplayer, până confirmă serverul). */
let myFormationPick: FormationPick | null = null;
/** Valul evenimentului pentru care e construit pop-up-ul (ca să-l construim o singură dată). */
let formationModalWave: number | null = null;

const pickName = (p: FormationPick) => (p === 'gold' ? 'War Chest' : FORMATIONS[p].name);

/** Pop-up-ul formațiilor: deschis la toți jucătorii cât timp se alege; jocul stă pe loc până aleg toți. */
function updateFormationModal(): void {
  const choice = match?.sim.formationChoice ?? null;
  $('formation-modal').classList.toggle('hidden', !choice);
  if (!match || !choice) {
    formationModalWave = null;
    myFormationPick = null;
    return;
  }
  const sim = match.sim;
  const slot = match.localSlot;
  // Cine a ales, a pierdut conexiunea și a revenit: alegerea lui vine de la server.
  if (slot >= 0 && sim.players[slot].castle.alive) myFormationPick ??= choice.picks[slot];
  const mine = slot >= 0 && sim.players[slot].castle.alive ? (choice.picks[slot] ?? myFormationPick) : null;
  const canPick = slot >= 0 && sim.players[slot].castle.alive && mine === null;

  if (formationModalWave !== choice.wave) {
    formationModalWave = choice.wave;
    const opts = $('formation-options');
    opts.innerHTML = '';
    for (const pick of [...FORMATION_IDS, 'gold'] as FormationPick[]) {
      const b = document.createElement('button');
      b.className = 'formation-option';
      b.dataset.pick = pick;
      if (pick === 'gold') {
        b.innerHTML = `<span class="style">No formation</span><b>War Chest</b><span class="gold">+${choice.gold} gold</span>
          <p>Take the gold instead. Your soldiers keep marching each at their own pace.</p>`;
      } else {
        const f = FORMATIONS[pick];
        b.innerHTML = `<span class="style">${f.style}</span><b>${f.name}</b><p>${f.describe}</p>`;
      }
      b.addEventListener('click', () => chooseFormation(pick));
      opts.appendChild(b);
    }
  }

  $('formation-text').textContent = canPick
    ? `Wave ${choice.wave + 1}: choose how your army marches for the rest of the game. The game is paused until every player has chosen.`
    : slot >= 0 && sim.players[slot].castle.alive
      ? `You chose ${pickName(mine!)}. Waiting for the other players…`
      : 'The players are choosing their battle formations. The game is paused until everyone has chosen.';
  // Doar în multiplayer: cât mai așteaptă serverul.
  $('formation-timer').classList.toggle('hidden', choice.left === undefined);
  setText($('formation-timer'), canPick ? `${choice.left} s left, then the computer chooses for you` : `The game continues in ${choice.left} s at most`);
  $('formation-options').querySelectorAll<HTMLButtonElement>('.formation-option').forEach((b) => {
    b.disabled = !canPick;
    b.classList.toggle('chosen', b.dataset.pick === mine);
  });
  $('formation-status').innerHTML = sim.players
    .filter((p) => p.castle.alive)
    .map((p) => {
      const tag = playerTag(p.slot);
      const done = choice.picks[p.slot] !== null;
      return `<li class="${done ? 'done' : ''}" style="--civ:${p.css}">${p.name}${tag ? ` (${escHtml(tag)})` : ''}: ${done ? 'ready' : 'choosing…'}</li>`;
    })
    .join('');
}

function chooseFormation(pick: FormationPick): void {
  if (!match || myFormationPick) return;
  myFormationPick = pick;
  if (net) mp.send({ t: 'formation', pick });
  else match.sim.chooseFormation(match.localSlot, pick);
  updateHud();
}

/** În modul spectator: ce face fiecare calculator (personalitate, aur, ce vrea să cumpere). */
function aiDetails(slot: number): string {
  const sim = match!.sim;
  const p = sim.players[slot];
  const ai = sim.aiFor(slot);
  if (!ai || !p.castle.alive) return '';
  const l = p.levels;
  const at = ai.goalLane === null ? '' : ` (${laneName(slot, ai.goalLane).toLowerCase()})`;
  const plan = ai.goal ? `${ai.defending ? 'Defending: ' : 'Next: '}${ACTION_NAMES[ai.goal]}${at}` : '';
  const personality = ai.personality[0].toUpperCase() + ai.personality.slice(1);
  const levy = lanesLeftToRight(slot).map((lane) => sim.barracksOf(slot, lane)!.levels.levy);
  return `<br>Conscription ${levy.join(' / ')} · Fortify ${l.fortify} · Trade ${l.trade} · Extra waves ${p.reinforcements}
    <br><span class="ai">${personality} AI · ${Math.floor(p.gold)} g${plan ? ' · ' + plan : ''}</span>`;
}

// ------------------------------------------------------------------ comenzile jucătorului

/**
 * O comandă a jucătorului (cumpărături, abilități, erou). În multiplayer o execută serverul, iar rezultatul vine cu
 * următoarea stare; altfel, simularea de aici.
 */
function command(msg: ClientMsg, run: (sim: Simulation, slot: number) => boolean): void {
  const mine = me();
  if (!match || !mine) return;
  if (net) mp.send(msg);
  else if (run(match.sim, mine.slot)) updateHud();
}

// ------------------------------------------------------------------ cetatea: castelul și barăcile

/**
 * Indicațiile de pe hartă de la primul meci, pe rând: întâi că își poate apăsa clădirile (cu câte un inel la ele), apoi
 * cum ajunge cu camera la lupte, fiindcă meciul începe aproape, la cetatea lui, și, de acolo, cum se întoarce. Browserul
 * ține minte sub numele astea ce a aflat.
 */
const PICKED = 'ec-picked-building';
const TRAVELED = 'ec-zoomed-out';
/** Cât (ms) rămâne scris cum te întorci la castel, dacă nu te întorci mai repede. */
const WAY_BACK_MS = 8000;
let wayBackTimer: number | undefined;
$('castle-icon').innerHTML = CASTLE_ICON;
/** Ce s-a aflat de când e deschisă pagina; ajunge și fără localStorage. */
const learned = new Set<string>();

function hasLearned(what: string): boolean {
  try {
    if (!learned.has(what) && localStorage.getItem(what) !== null) learned.add(what);
  } catch {
    // Fără localStorage, indicațiile apar din nou la următoarea vizită.
  }
  return learned.has(what);
}

function learn(what: string): void {
  if (learned.has(what)) return;
  learned.add(what);
  try {
    localStorage.setItem(what, '1');
  } catch {
    // Vezi hasLearned.
  }
  showHints();
}

function showHints(): void {
  const playing = !!me()?.castle.alive;
  const travel = playing && !hasLearned(TRAVELED);
  const away = travel && !!renderer?.wentAway;
  const pick = playing && !away && !hasLearned(PICKED);
  $('map-hint').hidden = !pick;
  renderer?.hintBuildings(pick);
  $('map-hint-zoom').hidden = !travel || away || pick;
  $('map-hint-back').hidden = !away;
}

/** Cine a dus prima dată camera la lupte află cum se întoarce la castel; cu asta, drumul e învățat. */
function watchTravel(): void {
  if (!renderer?.wentAway || hasLearned(TRAVELED)) return;
  if (renderer.cameBack) return learn(TRAVELED);
  if (wayBackTimer !== undefined) return;
  wayBackTimer = window.setTimeout(() => learn(TRAVELED), WAY_BACK_MS);
  showHints();
}

/** Cât timp (ms) panoul nu primește apăsări după ce s-a derulat singur. */
const SCROLL_GUARD_MS = 650;
let hudGuardUntil = 0;
// Ascultat înaintea butoanelor din panou (în faza de captură).
$('hud').addEventListener('click', (e) => performance.now() < hudGuardUntil && e.stopImmediatePropagation(), { capture: true });

/**
 * O clădire aleasă pe hartă sau cu o tastă: pe telefon panoul e sub hartă, deci îl aducem pe ecran dacă nu se vede tot.
 * El alunecă atunci sub deget, iar a doua atingere dintr-un dublu tap ar cumpăra ce a ajuns acolo: o ignorăm.
 */
function pickBuilding(building: FortressBuilding): void {
  if (!fortress) return;
  fortress.select(building);
  const panel = $('hud-fortress');
  const { top, bottom } = panel.getBoundingClientRect();
  const view = $('hud').getBoundingClientRect();
  // Pe telefonul ținut pe lat aurul stă lipit sus, deci panoul trebuie să înceapă sub el (scroll-margin-top în style.css).
  const from = Math.max(0, view.top) + parseFloat(getComputedStyle(panel).scrollMarginTop);
  const to = Math.min(window.innerHeight, view.bottom);
  const fits = bottom - top <= to - from;
  if (fits ? top >= from && bottom <= to : Math.abs(top - from) < 2) return;
  // Dacă nu încape tot, măcar numele clădirii și primele carduri.
  panel.scrollIntoView({ block: fits ? 'nearest' : 'start', behavior: 'smooth' });
  hudGuardUntil = performance.now() + SCROLL_GUARD_MS;
}

function buildFortress(): void {
  const mine = me();
  if (!match || !mine) return showHints();
  fortress = new FortressPanel(
    match.sim,
    mine.slot,
    {
      buy: (id, lane) => {
        command({ t: 'buy', id, lane }, (sim, slot) => sim.buy(slot, id, lane));
        learn(PICKED);
      },
      rebuild: (lane) => command({ t: 'rebuild', lane }, (sim, slot) => sim.rebuild(slot, lane)),
      sendHero: (lane, hero) => command({ t: 'hero', lane, hero }, (sim, slot) => sim.buyHero(slot, lane, hero)),
      selected: (building) => {
        renderer?.selectBuilding(building);
        learn(PICKED);
      },
    },
    (hero) => heroRules(mine.civ.heroes[hero]),
  );
  renderer?.selectBuilding(fortress.building);
  showHints();
}

let noteTimer: number | undefined;

/** Un anunț scurt peste hartă, pentru ce nu trebuie ratat dacă nu te uiți la jurnal. */
function mapNote(text: string): void {
  const note = $('map-note');
  note.textContent = text;
  note.hidden = false;
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => (note.hidden = true), 5000);
}

// ------------------------------------------------------------------ abilități (gratuite, cu reîncărcare)

function updateAbilities(): void {
  const mine = me();
  if (!match || !mine) return;
  const show = (id: string, cd: number | null) => {
    setText($(`${id}-cd`), cd === null ? '-' : cd > 0 ? `${Math.ceil(cd)}s` : 'READY');
    setOff($(id), cd !== 0);
  };
  show('hud-wrath', match.sim.wrathCooldown(mine.slot));
  show('hud-reinforce', match.sim.reinforceCooldown(mine.slot));
}

const castWrath = (): void => command({ t: 'wrath' }, (sim, slot) => sim.castWrath(slot));

$('hud-wrath').addEventListener('click', () => !isOff($('hud-wrath')) && castWrath());

const callReinforcements = (): void => command({ t: 'reinforce' }, (sim, slot) => sim.callReinforcements(slot));

$('hud-reinforce').addEventListener('click', () => !isOff($('hud-reinforce')) && callReinforcements());

// ------------------------------------------------------------------ eroul

infoBody($('hud-gold-rules')).innerHTML =
  `<b>Gold</b>: you earn it over time and for every enemy you kill.<br><b>Victory Monument</b>: when an empire has earned ` +
  `${Math.round((MONUMENT.ratios[0] - 1) * 100)}% more gold than any other (and at least ${MONUMENT.minLead} more), a monument rises ` +
  `behind its castle and its units (hero included) are worth +${MONUMENT.bountyPerLevel * 100}% gold to whoever kills them: ` +
  `+${MONUMENT.bountyPerLevel * 200}% at ${Math.round((MONUMENT.ratios[1] - 1) * 100)}% ahead, +${MONUMENT.bountyPerLevel * 300}% at ` +
  `${MONUMENT.ratios[2]}× the gold. It sinks again when the others catch up.`;

// Textul de la Castle Wrath vine de aici, ca cifra pentru eroi să urmeze MAX_UNIT_HP.
infoBody($('hud-wrath')).innerHTML =
  `Destroys every regular enemy unit around your fortress and along your lanes near it. Enemy heroes lose ` +
  `${MAX_UNIT_HP} health instead: one with more left survives.<span class="keyboard-only"><br />Shortcut: <b>F</b></span>`;

/**
 * „i”-ul cardului „Send X” de la barăci, unde alegi pe care erou îl trimiți: întâi ce face el, apoi regulile comune, scurt.
 * Text simplu: cardul nu-l citește ca HTML.
 */
function heroRules(hero: HeroDef): string {
  // Eroul-mașină (Vitruvius) lovește clădirile ca o mașină de asediu; ceilalți, ca un călăreț.
  const buildings = (hero.stats.buildingMult ?? HERO.buildingMult) > HERO.buildingMult ? 'as hard as a siege engine' : 'as hard as cavalry';
  return (
    `${hero.name}, ${hero.title} (${CLASS_NAMES[hero.stats.unitClass].toLowerCase()}). ` +
    `Aura: ${hero.aura.name}. Abilities: ${hero.abilities.map((a) => `"${a.name}"`).join(' and ')}. He hits buildings ${buildings}. ` +
    `He fights on this lane and uses his abilities on his own; your two heroes can fight at once, even on the same lane. ` +
    `Costs ${HERO.cost} gold. When he falls: wait ${HERO_LEVELS.respawnBase} s + ${HERO_LEVELS.respawnPerLevel} s per level, ` +
    `or pay ${HERO.cost} g + ${HERO.revivePerSecond} g per second left to bring him back now. ` +
    `He gains experience (XP) from his kills, and ${Math.round(HERO_LEVELS.allyXpShare * 100)}% from your army's kills near him. ` +
    `Each level: +${HERO_LEVELS.hpPerLevel * 100}% health and damage, +${HERO_LEVELS.powerPerLevel * 100}% ability and aura strength. ` +
    `He keeps his level when he dies.`
  );
}

/** În lista jucătorilor: nivelurile eroilor cumpărați măcar o dată, în ordinea lor („· Heroes Lv 7 · 3”; „/” ar citi „din”). */
function heroLevels(p: PlayerState): string {
  const bought = p.heroes.filter((h) => h.bought > 0);
  if (bought.length === 0) return '';
  const levels = p.heroes.map((h) => (h.bought > 0 ? h.level : '–')).join(' · ');
  return `<small class="hero-lv"> · Hero${bought.length > 1 ? 'es' : ''} Lv ${bought.length > 1 ? levels : bought[0].level}</small>`;
}

/** Rândurile eroilor din cardul de sus: numele, nivelul, starea și bara de viață, câte unul pentru fiecare erou. */
interface HeroRow {
  row: HTMLElement;
  level: HTMLElement;
  status: HTMLElement;
  hp: HTMLElement;
  power: HTMLElement;
}
let heroRows: HeroRow[] = [];

/** Cardul eroilor, sub abilități: cine sunt și ce fac acum. De trimis se trimit de la o baracă (panoul cetății). */
function buildHero(): void {
  const mine = me();
  const box = $('hud-hero');
  box.innerHTML = '';
  heroRows = [];
  if (!mine) return;
  const ability = (name: string, text: string) => `<br><b>${escHtml(name)}</b>: ${escHtml(text)}`;
  for (const hero of mine.civ.heroes) {
    const row = document.createElement('div');
    row.className = 'hero-row';
    row.innerHTML =
      `<span class="up-top"><span class="up-name"><b></b> <small class="hero-lvl"></small></span>` +
      `<span class="up-level hero-status"></span></span><span class="hpbar"><i></i></span>`;
    setText(row.querySelector('b')!, hero.short);
    const desc =
      `<b>${escHtml(hero.name)}</b>, ${escHtml(hero.title)} (${CLASS_NAMES[hero.stats.unitClass].toLowerCase()}). ` +
      `Send him from any standing barracks (${HERO.cost} gold): he fights on that lane and uses his abilities on his own.` +
      ability(`${hero.aura.name} (aura)`, hero.aura.description) +
      hero.abilities.map((a) => ability(a.name, `${a.description} (every ${a.cooldown} s)`)).join('') +
      '<br><span class="hero-power"></span>';
    const icon = infoIcon(desc, `About ${hero.short}`);
    row.querySelector('.up-top')!.append(icon);
    box.append(row);
    heroRows.push({
      row,
      level: row.querySelector<HTMLElement>('.hero-lvl')!,
      status: row.querySelector<HTMLElement>('.hero-status')!,
      hp: row.querySelector<HTMLElement>('.hpbar i')!,
      power: icon.querySelector<HTMLElement>('.hero-power')!,
    });
  }
  updateHero();
}

function updateHero(): void {
  const mine = me();
  if (!match || !mine) return;
  const sim = match.sim;
  for (const i of HERO_INDEXES) {
    const row = heroRows[i];
    if (!row) continue;
    const state = mine.heroes[i];
    const cd = sim.heroCooldown(mine.slot, i);
    const alive = sim.heroOf(mine.slot, i);
    const { level } = state;
    const xp = `${Math.floor(state.xp)} / ${heroXpToNext(level)} XP`;
    // Pe un singur rând și pe telefon, altfel tot ce e sub el ar sări: experiența stă la „i”, iar nivelurile noi apar și în jurnal.
    // Fără nimic după nivel, dacă meciul s-a terminat cu castelul tău în picioare.
    let status = '';
    if (alive) status = `${Math.ceil(alive.hp)} HP`;
    else if (!mine.castle.alive) status = 'Gone with castle';
    else if (cd) status = sim.barracksAlive(mine.slot) > 0 ? `${Math.ceil(cd)}s or ${sim.heroCost(mine.slot, i)} g` : `back in ${Math.ceil(cd)}s`;
    else if (cd === 0 && sim.barracksAlive(mine.slot) === 0) status = 'Needs a barracks';
    else if (cd === 0) status = mine.gold >= HERO.cost ? 'Send at barracks' : `Needs ${HERO.cost} g`;
    setText(row.level, `Lv ${level}`);
    setText(row.status, status);
    row.row.classList.toggle('away', !alive);
    row.hp.style.width = `${alive ? (alive.hp / alive.maxHp) * 100 : 0}%`;
    const power = heroPower(level);
    setText(
      row.power,
      level > 1
        ? `Level ${level} (${xp}): +${Math.round((heroHpFactor(level) - 1) * 100)}% health, +${Math.round((heroDamageFactor(level) - 1) * 100)}% damage, ` +
            `+${Math.round((power - 1) * 100)}% ability and aura strength. If he falls: ${heroRespawnTime(level)} s wait, or skip it for up to ${heroPrice(heroRespawnTime(level))} g.`
        : `Level 1 (${xp}). He gains experience from his kills, and a little from your army's kills near him. If he falls: ${heroRespawnTime(level)} s wait, or skip it for up to ${heroPrice(heroRespawnTime(level))} g.`,
    );
  }
}

/** Sub aur: cine are acum monumentul (și cât valorează în plus unitățile lui). */
function updateMonumentHint(): void {
  if (!match) return;
  const sim = match.sim;
  const leader = sim.players.find((p) => p.monument > 0 && p.castle.alive);
  const el = $('hud-monument');
  el.classList.toggle('hidden', !leader);
  if (!leader) return;
  const bonus = `+${Math.round((sim.bountyMult(leader.slot) - 1) * 100)}%`;
  setText(
    el,
    leader.slot === match.localSlot
      ? `Your Victory Monument stands: your units are worth ${bonus} gold to your enemies.`
      : `The ${leader.name} have a Victory Monument: their units are worth ${bonus} gold to you.`,
  );
}

function civOf(slot: number): CivDef {
  return match!.sim.players[slot].civ;
}

function handleEvents(events: SimEvent[]): void {
  if (!match || events.length === 0) return;
  const sim = match.sim;
  const local = match.localSlot;
  audio.onEvents(events, local);
  // Cine a făcut ceva: „You” pentru jucătorul de la acest ecran, altfel „The Vikings”. Fără asta, jurnalul îi spunea
  // „The Vikings destroyed…” sau „slain by the Vikings” chiar jucătorului care juca cu vikingii.
  const actor = (slot: number): string => (slot === local ? 'You' : `The ${sim.players[slot].name}`);
  const byWhom = (slot: number): string => (slot === local ? 'you' : `the ${sim.players[slot].name}`);
  for (const e of events) {
    // Un castel care se prăbușește cutremură camera (mai tare când e al tău).
    if (e.type === 'castleDestroyed') renderer?.shake(e.slot === match.localSlot ? 1 : 0.6, 1.1);
    if (e.type === 'towerDestroyed') {
      const lane = laneName(e.slot, e.lane).toLowerCase();
      const mine = e.slot === match.localSlot;
      const barracks = sim.barracksOf(e.slot, e.lane)!;
      const open = barracks.alive && sim.attackable(barracks) ? ` ${mine ? `Your ${lane} barracks` : 'The barracks next to it'} can be attacked now!` : '';
      const what = mine ? `a tower on your ${lane} lane` : `a tower of the ${sim.players[e.slot].name}`;
      pushLog(`${fmtTime(sim.time)} – ${actor(e.by)} destroyed ${what}.${open}`);
    }
    if (e.type === 'castleDestroyed') {
      const castle = e.slot === local ? 'your castle' : `the castle of the ${sim.players[e.slot].name}`;
      pushLog(`${fmtTime(sim.time)} – ${actor(e.by)} destroyed ${castle}.`);
      if (e.slot === match.localSlot && !sim.isOver) {
        showOverlay(
          'Defeat!',
          `Your castle was destroyed by the ${sim.players[e.by].name}. You finished ${ordinal(sim.players[e.slot].place!)} of 4.`,
          true,
        );
      }
      if (e.slot === match.localSlot) showHints();
    } else if (e.type === 'barracksDestroyed') {
      const mine = e.slot === match.localSlot;
      const what = mine ? `your ${laneName(e.slot, e.lane).toLowerCase()} barracks` : `a barracks of the ${sim.players[e.slot].name}`;
      // Castelul rămâne fără apărare la prima baracă pierdută; la următoarele n-o mai spunem.
      const opened = sim.castleExposed(e.slot) && sim.barracksAlive(e.slot) === sim.players[e.slot].barracks.length - 1;
      const next = mine
        ? ` Until you rebuild it, that lane gets fewer waves and no heroes${opened ? ', and your castle can be attacked' : ''}.`
        : opened
          ? ' Their castle can be attacked now!'
          : '';
      const text = `${actor(e.by)} destroyed ${what}.${next}`;
      pushLog(`${fmtTime(sim.time)} – ${text}`);
      if (mine) mapNote(text);
    } else if (e.type === 'rebuildStarted') {
      if (e.slot === match.localSlot)
        pushLog(`${fmtTime(sim.time)} – Your ${laneName(e.slot, e.lane).toLowerCase()} barracks is being rebuilt: ready in ${BARRACKS.rebuildTime}s.`);
    } else if (e.type === 'barracksRebuilt') {
      const safe = !sim.castleExposed(e.slot);
      if (e.slot === match.localSlot) {
        const lane = laneName(e.slot, e.lane).toLowerCase();
        pushLog(`${fmtTime(sim.time)} – Your ${lane} barracks stands again: all its waves march${safe ? ' and your castle is protected' : ''}.`);
      } else if (safe) {
        pushLog(`${fmtTime(sim.time)} – The ${sim.players[e.slot].name} rebuilt a barracks: their castle is protected again.`);
      }
    } else if (e.type === 'upgrade' && e.id === 'tier') {
      const p = sim.players[e.slot];
      const unit = (e.level === 1 ? p.civ.units.heavy : p.civ.units.siege).name;
      const reached = `reached Tier ${e.level + 1} and unlocked the ${unit}`;
      // La ceilalți contează doar prima baracă ajunsă la un tier nou (de atunci pot veni unitățile acelea).
      if (p.slot === match.localSlot) pushLog(`${fmtTime(sim.time)} – Your ${laneName(p.slot, e.lane!).toLowerCase()} barracks ${reached}.`);
      else if (p.barracks.filter((b) => b.levels.tier >= e.level).length === 1) pushLog(`${fmtTime(sim.time)} – The ${p.name} ${reached}.`);
    } else if (e.type === 'reinforcements') {
      const p = sim.players[e.slot];
      pushLog(`${fmtTime(sim.time)} – ${actor(p.slot)} sent an extra wave.`);
    } else if (e.type === 'hero') {
      const p = sim.players[e.slot];
      // e.lane e baza spre care merge eroul: poate fi chiar a ta, și atunci rândul e un avertisment.
      const target = e.lane === local ? 'you' : `the ${sim.players[e.lane].name}`;
      // Cu opt nume de eroi, la ceilalți jurnalul spune că e un erou.
      const who = p.slot === local ? `You sent ${p.civ.heroes[e.hero].short}` : `The ${p.name} sent their hero ${p.civ.heroes[e.hero].short}`;
      pushLog(`${fmtTime(sim.time)} – ${who} towards ${target}.`);
      if (p.slot === local) fortress?.heroSent(e.hero, e.lane);
    } else if (e.type === 'monument') {
      const p = sim.players[e.slot];
      const mineMon = p.slot === match.localSlot;
      const bonus = `+${Math.round((sim.bountyMult(p.slot) - 1) * 100)}%`;
      if (e.level === 0) {
        pushLog(`${fmtTime(sim.time)} – ${mineMon ? 'Your' : `The ${p.name}'`} Victory Monument sinks: the others caught up.`);
      } else if (mineMon) {
        pushLog(`${fmtTime(sim.time)} – You are far ahead: a Victory Monument rises behind your castle. Your units are worth ${bonus} gold to your enemies.`);
      } else {
        pushLog(`${fmtTime(sim.time)} – The ${p.name} are far ahead: a Victory Monument rises behind their castle. Their units are worth ${bonus} gold.`);
      }
    } else if (e.type === 'heroLevel') {
      const p = sim.players[e.slot];
      // Nivelele propriului erou le vedem pe toate; ale celorlalți, din 5 în 5.
      const name = p.civ.heroes[e.hero].short;
      if (p.slot === match.localSlot) pushLog(`${fmtTime(sim.time)} – Your hero ${name} reached level ${e.level}.`);
      else if (e.level % 5 === 0) pushLog(`${fmtTime(sim.time)} – ${name} (${p.name}) reached level ${e.level}.`);
    } else if (e.type === 'heroDied') {
      const p = sim.players[e.slot];
      const name = p.civ.heroes[e.hero].short;
      const hero = p.slot === local ? `Your hero ${name}` : `${name} (${p.name})`;
      pushLog(`${fmtTime(sim.time)} – ${hero} was slain by ${byWhom(e.by)}.`);
    } else if (e.type === 'heroAbility') {
      renderer?.showHeroAbility(civOf(e.slot).heroes[e.hero].abilities[e.ability], e.x, e.y);
    } else if (e.type === 'wrath') {
      renderer?.showWrath(e.slot);
      // Eroii care au scăpat (aveau mai multă viață decât MAX_UNIT_HP): fără rândul acesta, jucătorul vede doar
      // „N enemies destroyed” și nu înțelege de ce eroul e încă în picioare.
      // Eroii tăi, împreună („your heroes Caesar and Vitruvius”), apoi ai celorlalți, fiecare cu imperiul lui.
      const name = (s: { slot: number; hero: HeroIndex }) => civOf(s.slot).heroes[s.hero].short;
      const mineSurvived = e.survivors.filter((s) => s.slot === local).map(name);
      const heroes = [
        ...(mineSurvived.length > 0 ? [`your hero${mineSurvived.length > 1 ? 'es' : ''} ${mineSurvived.join(' and ')}`] : []),
        ...e.survivors.filter((s) => s.slot !== local).map((s) => `${name(s)} (${sim.players[s.slot].name})`),
      ];
      const count = e.survivors.length;
      const list = heroes.length > 1 ? `${heroes.slice(0, -1).join(', ')} and ${heroes[heroes.length - 1]}` : heroes[0];
      const names = list ? `${list[0].toUpperCase()}${list.slice(1)}` : '';
      const survived = names ? ` ${names} survived, ${count > 1 ? 'each ' : ''}losing ${MAX_UNIT_HP} health.` : '';
      // „0 enemies destroyed” lângă un erou care a scăpat sună ciudat: atunci spunem doar cine a scăpat.
      const killed = e.killed === 0 && names ? '' : `: ${e.killed} enem${e.killed === 1 ? 'y' : 'ies'} destroyed`;
      pushLog(`${fmtTime(sim.time)} – ${actor(e.slot)} unleashed Castle Wrath${killed}.${survived}`);
      // Când apeși F, jurnalul e de obicei sub marginea ecranului (pe telefon cu mult), deci cine a scăpat de Wrath-ul
      // tău apare și peste hartă. Când te lovește Wrath-ul altuia, cardul eroului tău arată deja viața scăzută.
      if (e.slot === local && names) {
        mapNote(`${names} survived your Castle Wrath${count > 1 ? '' : `, losing ${MAX_UNIT_HP} health`}.`);
      }
    } else if (e.type === 'formationChoice') {
      pushLog(`${fmtTime(sim.time)} – Battle Formations! Every empire chooses a formation or ${e.gold} gold.`);
    } else if (e.type === 'formationsChosen') {
      const picks = sim.players.filter((p) => p.castle.alive).map((p) => `${p.slot === match!.localSlot ? 'You' : p.name}: ${pickName(e.picks[p.slot])}`);
      pushLog(`${fmtTime(sim.time)} – Formations chosen. ${picks.join(', ')}.`);
      // În multiplayer a trecut timpul și a ales calculatorul: altfel ar scrie doar în jurnal, sub marginea ecranului.
      if (net && local >= 0 && sim.players[local].castle.alive && !myFormationPick) {
        mapNote(`Time ran out: the computer chose ${pickName(e.picks[local])} for you.`);
      }
    } else if (e.type === 'gameOver') {
      const winner = sim.players[e.winner];
      pushLog(`${fmtTime(sim.time)} – ${winner.slot === local ? 'You win' : `The ${winner.name} win`} the game!`);
      const human = me();
      if (!human) {
        showOverlay('Game over', `The ${winner.name} win after ${fmtTime(sim.time)}.`, false);
      } else if (winner === human) {
        showOverlay('Victory!', `You destroyed every enemy castle in ${fmtTime(sim.time)}.`, false);
      } else {
        showOverlay('Game over', `The ${winner.name} win. You finished ${ordinal(human.place!)} of 4.`, false);
      }
    }
  }
}

function pushLog(line: string): void {
  log = [line, ...log].slice(0, 6);
}

/** Fereastra de la final (sau de la eliminare), cu statisticile meciului de până acum. */
function showOverlay(title: string, text: string, canSpectate: boolean): void {
  if (spectating && canSpectate) return;
  statsPause = null;
  $('overlay-title').textContent = title;
  $('overlay-text').textContent = text;
  $('btn-spectate').classList.toggle('hidden', !canSpectate);
  $('btn-again').classList.remove('hidden');
  $('btn-again').textContent = net ? 'Main menu' : 'New game';
  $('btn-close-stats').classList.add('hidden');
  renderStats($('overlay-stats'), match!.sim, playerTag, net?.over);
  renderRematch();
  $('overlay').classList.remove('hidden');
}

/**
 * Statisticile în timpul meciului (butonul „Statistics” sau tasta T). Jocul stă pe pauză cât sunt deschise;
 * `statsPause` ține minte dacă era deja pe pauză, ca la închidere să revenim exact cum era.
 */
let statsPause: boolean | null = null;

function openLiveStats(): void {
  if (!match || !$('overlay').classList.contains('hidden')) return;
  const sim = match.sim;
  statsPause = match.paused;
  match.paused = true;
  $('overlay-title').textContent = 'Statistics';
  $('overlay-text').textContent = `Match in progress · ${fmtTime(sim.time)} · Wave ${sim.wave}`;
  $('btn-spectate').classList.add('hidden');
  $('btn-again').classList.add('hidden');
  $('btn-close-stats').classList.remove('hidden');
  renderStats($('overlay-stats'), sim, playerTag);
  renderRematch();
  $('overlay').classList.remove('hidden');
}

function closeLiveStats(): void {
  if (statsPause === null) return;
  $('overlay').classList.add('hidden');
  if (match) match.paused = statsPause;
  statsPause = null;
  updateSpeedButtons();
}

// ------------------------------------------------------------------ multiplayer

/** Ultima cameră în care am fost (ca să putem reveni în meci după o deconectare). */
let roomId: string | null = null;
/** Camera în care am jucat deja un meci: în lobby, rândul cu cine lipsește își păstrează locul, ca pagina să nu sară. */
let playedRoom: string | null = null;
/** Suntem acum în camera `roomId` (în lobby, în meci sau la rezultate); false după ce cade conexiunea. */
let inRoom = false;
let lobby: Extract<ServerMsg, { t: 'lobby' }> | null = null;

const mp = new MpClient(onServerMessage, onServerClosed, () =>
  setMpStatus('Waking up the multiplayer server, this can take up to a minute…'),
);

function showMultiplayer(): void {
  stopMatch();
  $('menu').classList.add('hidden');
  $('play').classList.add('hidden');
  $('overlay').classList.add('hidden');
  $('mp').classList.remove('hidden');
  $<HTMLInputElement>('mp-name').value = localStorage.getItem('ec-name') ?? '';
  renderLobby();
  updateMpOffline();
  window.scrollTo(0, 0);
}

/** Fără internet, multiplayer-ul nu merge: spunem asta pe ecranul lui și oprim butoanele. */
function updateMpOffline(): void {
  const offline = !navigator.onLine;
  for (const id of ['mp-create', 'mp-join']) $<HTMLButtonElement>(id).disabled = offline;
  if (offline) setMpStatus("You're offline. Multiplayer needs an internet connection.");
  else if ($('mp-status').textContent?.startsWith("You're offline")) setMpStatus('');
}
window.addEventListener('online', updateMpOffline);
window.addEventListener('offline', updateMpOffline);

function playerName(): string {
  const name = $<HTMLInputElement>('mp-name').value.trim().slice(0, NAME_MAX);
  localStorage.setItem('ec-name', name);
  return name || 'Player';
}

function setMpStatus(text: string): void {
  $('mp-status').textContent = text;
  renderRematch();
}

function createRoom(): void {
  setMpStatus('Connecting…');
  mp.send({ t: 'create', name: playerName(), token: playerToken() });
}

function joinRoom(code: string): void {
  const room = code.trim().toLowerCase();
  if (!isRoomId(room)) {
    setMpStatus('That is not a valid room code. It looks like xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.');
    return;
  }
  setMpStatus('Connecting…');
  mp.send({ t: 'join', room, name: playerName(), token: playerToken() });
}

function leaveRoom(): void {
  if (mp.connected) mp.send({ t: 'leave' });
  mp.close();
  lobby = null;
  inRoom = false;
  setMpStatus('');
  if (new URLSearchParams(location.search).has('room')) history.replaceState(null, '', location.pathname);
}

function onServerMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case 'error':
      setMpStatus(msg.message);
      // Pe telefon, rândul acesta e sub butoane, adesea sub marginea ecranului.
      $('mp-status').scrollIntoView({ block: 'nearest' });
      return;
    case 'lobby': {
      const first = !lobby && !net;
      lobby = msg;
      roomId = msg.room;
      inRoom = true;
      if (net) {
        // După meci, camera redevine lobby. Cât se uită la rezultate, jucătorul rămâne pe ele; ajunge aici cu „Rematch”.
        if (!msg.slots[msg.you]?.results) showMultiplayer();
        else if (!net.closed) closeMatch(net, msg);
      }
      setMpStatus('');
      // Civilizația aleasă în meniul principal devine alegerea din cameră.
      if (first && selectedCiv && !msg.slots[msg.you]?.civ) {
        mp.send({ t: 'civ', civ: selectedCiv });
      }
      renderLobby();
      return;
    }
    case 'start':
      lobby = null;
      roomId = playedRoom = msg.room;
      inRoom = true;
      stopMatch();
      setMpStatus('');
      watchOnly = false;
      net = new NetMatch(msg);
      showMatch(net);
      return;
    case 'snap':
      net?.receive(msg);
      return;
  }
}

/** Camera s-a redeschis: meciul nu mai merge pe server, chiar dacă nu are un câștigător (l-a oprit cineva, pentru revanșă). */
function closeMatch(ended: NetMatch, { slots }: Extract<ServerMsg, { t: 'lobby' }>): void {
  ended.closed = true;
  // Cu câștigător, fereastra de final apare din evenimentul lui.
  if (ended.sim.isOver) return;
  const by = slots.find((s) => s?.connected && !s.results)?.name;
  showOverlay('Match ended', `${by ? `${by} chose a rematch. ` : ''}${myPlace()}`, false);
}

/** „You finished 3rd of 4.”, pentru cine a fost eliminat. */
const myPlace = () => (me()?.place ? `You finished ${ordinal(me()!.place!)} of 4.` : '');

function onServerClosed(reason: string, canRejoin: boolean): void {
  // Cui îi cade conexiunea din lobby îi punem codul la îndemână: cine a creat camera nu l-a scris niciodată.
  if (lobby && !net && canRejoin) $<HTMLInputElement>('mp-code').value = lobby.room;
  lobby = null;
  inRoom = false;
  if (net?.over && canRejoin) {
    // Meciul s-a terminat: statisticile rămân pe ecran, iar butonul de revanșă reface conexiunea.
    setMpStatus(`${reason} Press Rematch to go back to your room.`);
  } else if (net) {
    stopMatch();
    $('play').classList.add('hidden');
    $('overlay').classList.add('hidden');
    $('mp').classList.remove('hidden');
    if (roomId && canRejoin) $<HTMLInputElement>('mp-code').value = roomId;
    setMpStatus(
      canRejoin ? `${reason} The computer is playing for you meanwhile: join the same room again to take your empire back.` : reason,
    );
  } else {
    setMpStatus(reason);
  }
  renderLobby();
}

function renderLobby(): void {
  const inRoom = !!lobby;
  $('mp-entry').classList.toggle('hidden', inRoom);
  $('mp-lobby').classList.toggle('hidden', !inRoom);
  if (!lobby) return;
  const { slots, you, host, room } = lobby;
  $('mp-room-id').textContent = room;

  // După un meci: cine e încă la rezultate și cui i-a căzut conexiunea.
  const dropped = slots.flatMap((s) => (s && !s.connected ? [s.name] : []));
  const atResults = slots.flatMap((s) => (s?.connected && s.results ? [s.name] : []));
  const anyAway = dropped.length + atResults.length > 0;
  $('mp-slots').innerHTML = slots
    .map((s: LobbySlot | null, i: number) => {
      const civ = s?.civ ? CIVS.find((c) => c.id === s.civ)! : null;
      const away = s && !s.connected ? 'Connection lost' : s?.results ? 'Still at the results' : '';
      const who = s ? `${escHtml(s.name)}${i === you ? ' (You)' : ''}${i === host ? ' ★' : ''}` : 'Computer (AI)';
      return `<li class="${s ? '' : 'ai'} ${i === you ? 'me' : ''}" ${civ ? `style="--civ:${civ.css}"` : ''}>
          <div class="pos">${SLOT_NAMES[i]}</div>
          <div class="who" title="${i === host ? 'Host: starts the game' : ''}">${who}</div>
          <div class="civ">${civ ? civ.name : 'Random empire'}</div>
          ${anyAway || playedRoom === room ? `<div class="away">${away}</div>` : ''}
        </li>`;
    })
    .join('');

  const civs = $('mp-civs');
  // Butoanele se refac la fiecare mesaj de la server; dacă focusul era pe unul, îl punem înapoi pe același imperiu.
  const focusedCiv = civs.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.civ : null;
  civs.innerHTML = '';
  const mine = slots[you]?.civ ?? null;
  for (const civ of PLAYABLE_CIVS) {
    const b = document.createElement('button');
    b.dataset.civ = civ.id;
    b.style.setProperty('--civ', civ.css);
    b.classList.toggle('active', civ.id === mine);
    b.setAttribute('aria-pressed', String(civ.id === mine));
    // Mai mulți jucători pot alege aceeași civilizație.
    const also = slots.filter((s, i) => i !== you && s?.civ === civ.id).map((s) => s!.name);
    // Pe buton, numele specialității: punctul forte se vede și fără hover (pe telefon nu există hover).
    b.innerHTML =
      `<b>${escHtml(civ.name)}</b><span class="mp-spec">${escHtml(civ.specialty!.name)}</span>` +
      (also.length ? `<span class="mp-also">Also chosen by ${escHtml(also.join(', '))}</span>` : '') +
      '<span class="check-badge" aria-hidden="true">✓</span>';
    b.title = `${civ.specialty!.name}: ${specialtySummary(civ)}\n${civ.bonus}${also.length ? `\nAlso chosen by ${also.join(', ')}` : ''}`;
    b.addEventListener('click', () => mp.send({ t: 'civ', civ: civ.id === mine ? null : civ.id }));
    civs.appendChild(b);
    if (focusedCiv === civ.id) b.focus({ preventScroll: true });
  }
  // Sub butoane, specialitatea și bonusul imperiului ales (cardurile cu detalii sunt doar în meniul principal).
  const chosen = PLAYABLE_CIVS.find((c) => c.id === mine);
  if (chosen) {
    const bonus = document.createElement('p');
    bonus.className = 'mp-bonus';
    bonus.textContent = chosen.bonus;
    $('mp-specialty').replaceChildren(specialtyText(chosen), bonus);
  } else {
    $('mp-specialty').replaceChildren('Pick an empire, or leave it to chance and start with a random one.');
  }

  const humans = slots.filter(Boolean).length;
  const isHost = you === host;
  $('mp-start').classList.toggle('hidden', !isHost);
  const ai = ROOM_SIZE - humans;
  const awayNote =
    (atResults.length ? `${listNames(atResults)} ${atResults.length > 1 ? 'are' : 'is'} still at the results. ` : '') +
    (dropped.length ? `${listNames(dropped)} lost connection. ` : '');
  $('mp-wait').textContent = !isHost
    ? `Waiting for ${slots[host]?.name ?? 'the host'} to start the game…`
    : anyAway
      ? `${awayNote}If you start now, the computer plays for them until they join.`
      : `${humans} of ${ROOM_SIZE} players in the room${ai ? `, the computer will play the other ${ai}` : ''}. Start when everyone is here.`;
}

function roomLink(): string {
  return `${location.origin}${location.pathname}?room=${lobby?.room ?? ''}`;
}

async function copy(text: string, button: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    const old = button.textContent;
    button.textContent = 'Copied!';
    setTimeout(() => (button.textContent = old), 1200);
  } catch {
    window.prompt('Copy this:', text);
  }
}

// ------------------------------------------------------------------ revanșa

/** „Ana”, „Ana and Dan”, „Ana, Dan and Ion”. */
const listNames = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Revanșa fără să așteptăm finalul (vezi NetMatch.canRematch) a fost deja oferită. */
let rematchShown = false;

/**
 * Când au căzut castelele tuturor oamenilor, meciul mai poate dura mult între calculatoare: îi spunem și celui care
 * privește în continuare că se poate juca din nou. Cine are deja fereastra deschisă vede butonul apărând în ea.
 */
function offerEarlyRematch(): void {
  if (!net || net.over || net.canRematch === rematchShown) return;
  rematchShown = net.canRematch;
  if (rematchShown && $('overlay').classList.contains('hidden')) {
    spectating = false;
    showOverlay('All players are out', `Only computers are still fighting. ${myPlace()}`, true);
  } else renderRematch();
}

/** În fereastra de final din multiplayer: butonul de revanșă și rândul care spune ce se întâmplă în cameră. */
function renderRematch(): void {
  const live = statsPause !== null;
  const offer = !!net && (net.over || net.canRematch);
  $('hud-rematch').classList.toggle('hidden', !offer);
  // În statisticile din timpul meciului apare doar când revanșa se poate cere.
  const shown = !!net && (!live || offer);
  $('overlay-foot').classList.toggle('sticky', !!net);
  $('overlay-room').classList.toggle('hidden', !shown);
  const button = $<HTMLButtonElement>('btn-rematch');
  button.classList.toggle('hidden', !offer);
  button.textContent = lobby?.started ? 'Join the rematch' : 'Rematch';
  button.disabled = mp.connecting;
  // Un singur buton auriu: ce vrea de obicei jucătorul acum.
  $('btn-again').classList.toggle('primary', !net);
  $('btn-spectate').classList.toggle('primary', !!net && !offer);
  if (shown) $('overlay-room').textContent = rematchNote(net!);
}

function rematchNote(net: NetMatch): string {
  const playedWithOthers = net.names.filter(Boolean).length > 1;
  // Întâi ce nu merge („Connection lost”, „No room with this code”) sau ce așteptăm („Connecting…”).
  const status = $('mp-status').textContent;
  if (status) return status;
  if (!net.over) {
    return net.canRematch
      ? `Rematch ends this match${playedWithOthers ? ' for everyone' : ''}.`
      : 'Stay until the end for a rematch. Main menu leaves the room.';
  }
  if (lobby?.started) return 'The rematch has started. The computer plays for you until you join.';
  const others = lobby?.slots.filter((s, i) => s && i !== lobby!.you) as LobbySlot[] | undefined;
  const waiting = others?.filter((s) => s.connected && !s.results).map((s) => s.name) ?? [];
  if (waiting.length) return `${listNames(waiting)} ${waiting.length > 1 ? 'are' : 'is'} waiting in the room.`;
  if (others?.length === 0 && playedWithOthers) return 'Everyone else left the room. You can invite them again from there.';
  return 'Rematch takes you back to your room.';
}

/** Înapoi în camera în care am jucat; serverul răspunde cu lobby-ul ei sau, dacă revanșa a pornit, direct cu meciul. */
function rematch(): void {
  if (inRoom) mp.send({ t: 'rematch' });
  else if (roomId) {
    // Conexiunea a căzut cât ne uitam la rezultate. Dacă serverul refuză (de ex. revanșa a pornit), butonul încearcă din nou.
    joinRoom(roomId);
    renderRematch();
  }
}

// ------------------------------------------------------------------ inițializare

// Doar în modul de dezvoltare (npm run dev): acces la meciul curent și la grafică din consola browserului.
if (import.meta.env.DEV) Object.assign(window, { ec: () => match, ecr: () => renderer });

renderMenu();
document.querySelectorAll('.counter-rules').forEach((el) => (el.textContent = COUNTER_RULES));
initInfoTips();

$('btn-start').addEventListener('click', () => selectedCiv && startMatch(selectedCiv));
$('btn-watch').addEventListener('click', () => startMatch(null));
$('btn-mp').addEventListener('click', showMultiplayer);
$('mp-back').addEventListener('click', showMenu);
$('mp-create').addEventListener('click', createRoom);
$('mp-join').addEventListener('click', () => joinRoom($<HTMLInputElement>('mp-code').value));
$('mp-code').addEventListener('keydown', (e) => e.key === 'Enter' && joinRoom($<HTMLInputElement>('mp-code').value));
$('mp-start').addEventListener('click', () => mp.send({ t: 'start' }));
$('mp-leave').addEventListener('click', () => {
  leaveRoom();
  renderLobby();
});
$('mp-copy-code').addEventListener('click', (e) => copy(lobby?.room ?? '', e.currentTarget as HTMLElement));
$('mp-copy-link').addEventListener('click', (e) => copy(roomLink(), e.currentTarget as HTMLElement));
$('btn-menu').addEventListener('click', showMenu);
$('btn-again').addEventListener('click', showMenu);
$('btn-rematch').addEventListener('click', rematch);
$('hud-rematch').addEventListener('click', rematch);
$('btn-stats').addEventListener('click', openLiveStats);
// Fereastra „How to play”: se deschide din meniu, se închide cu butonul, cu Escape sau apăsând pe fundal;
// focusul se întoarce pe butonul din meniu, ca navigarea cu tastatura să continue de unde era.
let helpReturnFocus: HTMLElement | null = null;
function openHelp(): void {
  helpReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  showWindow($('help-modal'), true);
}
function closeHelp(): void {
  showWindow($('help-modal'), false);
  helpReturnFocus?.focus();
}
$('btn-how').addEventListener('click', openHelp);
$('help-close').addEventListener('click', closeHelp);
$('help-modal').addEventListener('click', (e) => e.target === $('help-modal') && closeHelp());
$('help-modal').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeHelp();
});
$('btn-settings').addEventListener('click', settings.open);
$('btn-settings-menu').addEventListener('click', settings.open);
$('btn-credits').addEventListener('click', () => $<HTMLDialogElement>('credits').showModal());
$('btn-close-stats').addEventListener('click', closeLiveStats);
$('btn-spectate').addEventListener('click', () => {
  spectating = true;
  $('overlay').classList.add('hidden');
});
document.querySelectorAll<HTMLButtonElement>('.speed button').forEach((b) =>
  b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))),
);

// Un link de forma ...?room=<cod> deschide direct ecranul de multiplayer, cu codul completat.
const linkRoom = new URLSearchParams(location.search).get('room');
if (linkRoom && isRoomId(linkRoom)) {
  showMultiplayer();
  $<HTMLInputElement>('mp-code').value = linkRoom;
}

// M pornește / oprește tot sunetul, oriunde în joc (nu și când scrii într-un câmp, de exemplu numele).
document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
  if (e.code === 'KeyM' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) settings.toggleMute();
});

document.addEventListener('keydown', (e) => {
  if (!match || $('play').classList.contains('hidden') || settings.isOpen()) return;
  if (statsPause !== null) {
    // Cât sunt deschise statisticile, T sau Escape le închid; restul tastelor nu fac nimic.
    if (e.key === 't' || e.key === 'T' || e.key === 'Escape') closeLiveStats();
    return;
  }
  if (e.key === 't' || e.key === 'T') openLiveStats();
  else if (e.code === 'Space') {
    e.preventDefault();
    setSpeed(0);
  } else if (e.key === '1') setSpeed(1);
  else if (e.key === '2') setSpeed(2);
  else if (e.key === '3') setSpeed(4);
  else if (e.code === 'KeyF') castWrath();
  else if (e.code === 'KeyR') callReinforcements();
  else if (fortress && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // Clădirile tale: X = castelul, C / V / B = barăcile din stânga, din mijloc și din dreapta (nu Ctrl+C, Ctrl+V).
    const i = FORTRESS_KEYS.findIndex((k) => e.code === `Key${k}`);
    if (i >= 0) pickBuilding(fortress.buildings[i]);
  }
});
