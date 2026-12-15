import './style.css';
import { ACTION_NAMES } from './game/ai';
import { CIVS, PLAYABLE_CIVS, type CivDef, type CivId } from './game/civs';
import { HUMAN_SLOT } from './game/config';
import { CLASS_NAMES, COUNTER_RULES } from './game/counters';
import { UPGRADES, UPGRADE_BY_ID, upgradeLevel, type UpgradeId } from './game/economy';
import { Rng } from './game/rng';
import { Simulation, type SimEvent } from './game/sim';
import { MatchController } from './match';
import { fmtTime, renderStats } from './stats';
import { Renderer3D } from './render3d/Renderer3D';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let selectedCiv: CivId | null = null;
let renderer: Renderer3D | null = null;
let match: MatchController | null = null;
let hudTimer: number | undefined;
let log: string[] = [];
/** Jucătorul a pierdut, dar a ales să privească în continuare. */
let spectating = false;
/** Modul spectator: patru calculatoare joacă între ele, fără jucător uman. */
let watchOnly = false;

// ------------------------------------------------------------------ meniu

function renderMenu(): void {
  const cards = $('civ-cards');
  cards.innerHTML = '';
  for (const civ of CIVS) {
    const card = document.createElement('button');
    card.className = civ.testOnly ? 'civ-card test' : 'civ-card';
    card.style.setProperty('--civ', civ.css);
    card.innerHTML = `
      <h3>${civ.name}${civ.testOnly ? ' <span class="badge">TEST</span>' : ''}</h3>
      <p class="bonus">${civ.bonus}</p>
      <p>${civ.description}</p>
      <ul>
        <li>${civ.units.melee.name} <span class="cls">${CLASS_NAMES[civ.units.melee.unitClass]}</span></li>
        <li>${civ.units.ranged.name} <span class="cls">${CLASS_NAMES[civ.units.ranged.unitClass]}</span></li>
        <li>Tier 2: ${civ.units.heavy.name} <span class="cls">${CLASS_NAMES[civ.units.heavy.unitClass]}</span></li>
        <li>Tier 3: ${civ.units.siege.name} <span class="cls">${CLASS_NAMES[civ.units.siege.unitClass]}</span></li>
      </ul>`;
    card.addEventListener('click', () => {
      selectedCiv = civ.id;
      cards.querySelectorAll('.civ-card').forEach((c) => c.classList.toggle('selected', c === card));
      $<HTMLButtonElement>('btn-start').disabled = false;
    });
    cards.appendChild(card);
  }
}

function showMenu(): void {
  stopMatch();
  $('overlay').classList.add('hidden');
  $('play').classList.add('hidden');
  $('menu').classList.remove('hidden');
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ meci

/** Pornește un meci; fără civilizație (null), e modul spectator: patru calculatoare între ele. */
function startMatch(civId: CivId | null): void {
  stopMatch();
  const seed = Date.now() >>> 0;
  const others = new Rng(seed).shuffle(PLAYABLE_CIVS.filter((c) => c.id !== civId).map((c) => c.id));
  const civs: CivId[] = [];
  for (let slot = 0; slot < 4; slot++) civs.push(slot === HUMAN_SLOT && civId ? civId : others.shift()!);

  watchOnly = civId === null;
  match = new MatchController(new Simulation({ civs, humanSlot: watchOnly ? -1 : HUMAN_SLOT, seed }));
  log = [];
  spectating = false;
  $('hud-economy').classList.toggle('hidden', watchOnly);
  $('hud-watch').classList.toggle('hidden', !watchOnly);

  $('menu').classList.add('hidden');
  $('overlay').classList.add('hidden');
  $('play').classList.remove('hidden');
  // Pe telefon meniul e lung și pagina rămâne derulată în jos după click pe „Start game”.
  window.scrollTo(0, 0);

  renderer = new Renderer3D($('game-container'), match);
  buildShop();

  setSpeed(1);
  hudTimer = window.setInterval(updateHud, 200);
  updateHud();
}

function stopMatch(): void {
  if (hudTimer !== undefined) window.clearInterval(hudTimer);
  hudTimer = undefined;
  statsPause = null;
  renderer?.dispose();
  renderer = null;
  match = null;
}

function setSpeed(speed: number): void {
  if (!match) return;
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
  handleEvents(sim.takeEvents());

  $('hud-time').textContent = fmtTime(sim.time);
  $('hud-wave').textContent = String(sim.wave);
  $('hud-next').textContent = sim.isOver ? '-' : `${Math.ceil(sim.nextWaveAt - sim.time)}s`;

  const me = sim.players.find((p) => p.isHuman);
  if (me) {
    $('hud-gold').textContent = String(Math.floor(me.gold));
    $('hud-income').textContent = `+${sim.income(me.slot).toFixed(1)} / s`;
    updateShop();
  }

  $('hud-players').innerHTML = sim.players
    .map((p) => {
      const c = p.castle;
      const hp = Math.round((c.hp / c.maxHp) * 100);
      const status = c.alive ? `${Math.ceil(c.hp)} / ${c.maxHp}` : `Eliminated · ${ordinal(p.place!)} place`;
      return `
        <div class="player ${c.alive ? '' : 'dead'} ${p.isHuman ? 'me' : ''}" style="--civ:${p.civ.css}">
          <div class="top"><span>${p.civ.name}${p.isHuman ? ' (You)' : ''}</span><span>${c.alive ? hp + '%' : '✖'}</span></div>
          <div class="hpbar"><i style="width:${hp}%"></i></div>
          <div class="meta">Castle: ${status}${c.alive ? `<br>Towers: ${sim.towersAlive(p.slot)} / ${p.towers.length} · ${sim.castleExposed(p.slot) ? 'Gate breached' : 'Gates holding'}` : ''}<br>Units: ${sim.unitCount(p.slot)} · Kills: ${p.kills}<br>Tier ${p.levels.tier + 1} · Attack ${p.levels.attack} · Armor ${p.levels.armor}${watchOnly ? aiDetails(p.slot) : ''}</div>
        </div>`;
    })
    .join('');

  $('hud-log').innerHTML = log.map((l) => `<li>${l}</li>`).join('');
}

/** În modul spectator: ce face fiecare calculator (personalitate, aur, ce vrea să cumpere). */
function aiDetails(slot: number): string {
  const sim = match!.sim;
  const p = sim.players[slot];
  const ai = sim.aiFor(slot);
  if (!ai || !p.castle.alive) return '';
  const l = p.levels;
  const plan = ai.goal ? `${ai.defending ? 'Defending: ' : 'Next: '}${ACTION_NAMES[ai.goal]}` : '';
  const personality = ai.personality[0].toUpperCase() + ai.personality.slice(1);
  return `<br>Conscription ${l.levyMelee} + ${l.levyRanged} · Fortify ${l.fortify} · Trade ${l.trade} · Extra waves ${p.reinforcements}
    <br><span class="ai">${personality} AI · ${Math.floor(p.gold)} g${plan ? ' · ' + plan : ''}</span>`;
}

// ------------------------------------------------------------------ magazin (upgrade-uri)

/**
 * Butoanele de upgrade sunt create o singură dată pe meci și apoi doar actualizate.
 * (Dacă le-am reconstrui la fiecare actualizare a HUD-ului, click-urile s-ar pierde.)
 */
type ShopId = UpgradeId | 'reinforcements';
const shopButtons = new Map<ShopId, HTMLButtonElement>();

function buildShop(): void {
  const shop = $('hud-shop');
  shop.innerHTML = '';
  shopButtons.clear();
  const me = match?.sim.players.find((p) => p.isHuman);
  if (!me) return;
  const units = me.civ.units;
  const entries: { id: ShopId; name: string }[] = [
    ...UPGRADES.map((up) => ({
      id: up.id,
      // Conscription are câte un buton pentru fiecare tip de soldat, cu nivelul maxim comun.
      name: up.id === 'levyMelee' ? `${up.name}: ${units.melee.name}` : up.id === 'levyRanged' ? `${up.name}: ${units.ranged.name}` : up.name,
    })),
    { id: 'reinforcements', name: 'Reinforcements' },
  ];
  for (const entry of entries) {
    const b = document.createElement('button');
    b.className = 'upgrade';
    b.dataset.id = entry.id;
    b.innerHTML = `
      <span class="up-top"><b></b><span class="up-cost"></span></span>
      <span class="up-desc"></span>
      <span class="up-level"></span>`;
    b.querySelector('b')!.textContent = entry.name;
    b.addEventListener('click', () => buyShopItem(entry.id));
    shop.appendChild(b);
    shopButtons.set(entry.id, b);
  }
  updateShop();
}

function buyShopItem(id: ShopId): void {
  if (!match) return;
  const sim = match.sim;
  const me = sim.players.find((p) => p.isHuman);
  if (!me) return;
  const ok = id === 'reinforcements' ? sim.callReinforcements(me.slot) : sim.buy(me.slot, id);
  if (ok) updateHud();
}

function updateShop(): void {
  if (!match) return;
  const sim = match.sim;
  const me = sim.players.find((p) => p.isHuman);
  if (!me) return;
  for (const [id, b] of shopButtons) {
    if (id === 'reinforcements') {
      const cost = sim.reinforcementCost(me.slot);
      setText(b.querySelector('.up-cost')!, cost === null ? '-' : `${cost} g`);
      setText(b.querySelector('.up-desc')!, 'Send an extra wave right now, with the same troops as a normal wave');
      const n = me.reinforcements;
      setText(b.querySelector('.up-level')!, `Called ${n} time${n === 1 ? '' : 's'} · price grows with each wave`);
      b.disabled = cost === null || me.gold < cost;
      continue;
    }
    const def = UPGRADE_BY_ID[id];
    const level = upgradeLevel(me.levels, id);
    const cost = sim.upgradeCost(me.slot, id);
    const maxed = level >= def.maxLevel;
    let levelText = `Level ${level} / ${def.maxLevel}`;
    if (id === 'tier') levelText = `Tier ${level + 1} / ${def.maxLevel + 1}`;
    else if (def.pool) levelText = `Level ${level} / ${def.maxLevel} (shared) · ${me.levels[id]} of these`;
    setText(b.querySelector('.up-cost')!, maxed ? 'MAX' : cost === null ? '-' : `${cost} g`);
    setText(b.querySelector('.up-desc')!, maxed ? 'Fully upgraded.' : def.describe(me.levels[id], me.civ));
    setText(b.querySelector('.up-level')!, levelText);
    b.disabled = !sim.canBuy(me.slot, id);
    b.classList.toggle('maxed', maxed);
  }
}

/** Schimbă textul doar dacă e diferit (fără să atingem DOM-ul degeaba). */
function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function civOf(slot: number): CivDef {
  return match!.sim.players[slot].civ;
}

function handleEvents(events: SimEvent[]): void {
  if (!match || events.length === 0) return;
  const sim = match.sim;
  for (const e of events) {
    if (e.type === 'towerDestroyed') {
      const breached = sim.castleExposed(e.slot) ? ' The castle is open to attack!' : '';
      pushLog(`${fmtTime(sim.time)} – The ${civOf(e.by).name} destroyed a ${civOf(e.slot).name} tower.${breached}`);
    }
    if (e.type === 'castleDestroyed') {
      pushLog(`${fmtTime(sim.time)} – The ${civOf(e.by).name} destroyed the ${civOf(e.slot).name}' castle.`);
      if (sim.players[e.slot].isHuman && !sim.isOver) {
        showOverlay(
          'Defeat!',
          `Your castle was destroyed by the ${civOf(e.by).name}. You finished ${ordinal(sim.players[e.slot].place!)} of 4.`,
          true,
        );
      }
    } else if (e.type === 'upgrade' && e.id === 'tier') {
      const p = sim.players[e.slot];
      const unit = e.level === 1 ? p.civ.units.heavy : p.civ.units.siege;
      const who = p.isHuman ? 'You' : `The ${p.civ.name}`;
      pushLog(`${fmtTime(sim.time)} – ${who} reached Tier ${e.level + 1} and unlocked the ${unit.name}.`);
    } else if (e.type === 'reinforcements') {
      const p = sim.players[e.slot];
      pushLog(`${fmtTime(sim.time)} – ${p.isHuman ? 'You' : `The ${p.civ.name}`} sent an extra wave.`);
    } else if (e.type === 'gameOver') {
      const winner = sim.players[e.winner];
      pushLog(`${fmtTime(sim.time)} – The ${winner.civ.name} win the game!`);
      const human = sim.players.find((p) => p.isHuman);
      if (!human) {
        showOverlay('Game over', `The ${winner.civ.name} win after ${fmtTime(sim.time)}.`, false);
      } else if (winner.isHuman) {
        showOverlay('Victory!', `The ${winner.civ.name} destroyed every enemy castle in ${fmtTime(sim.time)}.`, false);
      } else {
        showOverlay('Game over', `The ${winner.civ.name} win. You finished ${ordinal(human.place!)} of 4.`, false);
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
  $('btn-close-stats').classList.add('hidden');
  renderStats($('overlay-stats'), match!.sim);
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
  renderStats($('overlay-stats'), sim);
  $('overlay').classList.remove('hidden');
}

function closeLiveStats(): void {
  if (statsPause === null) return;
  $('overlay').classList.add('hidden');
  if (match) match.paused = statsPause;
  statsPause = null;
  updateSpeedButtons();
}

// ------------------------------------------------------------------ inițializare

// Doar în modul de dezvoltare (npm run dev): acces la meciul curent și la grafică din consola browserului.
if (import.meta.env.DEV) Object.assign(window, { ec: () => match, ecr: () => renderer });

renderMenu();
document.querySelectorAll('.counter-rules').forEach((el) => (el.textContent = COUNTER_RULES));

$('btn-start').addEventListener('click', () => selectedCiv && startMatch(selectedCiv));
$('btn-watch').addEventListener('click', () => startMatch(null));
$('btn-menu').addEventListener('click', showMenu);
$('btn-again').addEventListener('click', showMenu);
$('btn-stats').addEventListener('click', openLiveStats);
$('btn-close-stats').addEventListener('click', closeLiveStats);
$('btn-spectate').addEventListener('click', () => {
  spectating = true;
  $('overlay').classList.add('hidden');
});
document.querySelectorAll<HTMLButtonElement>('.speed button').forEach((b) =>
  b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))),
);

document.addEventListener('keydown', (e) => {
  if (!match || $('play').classList.contains('hidden')) return;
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
});
