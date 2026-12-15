import './style.css';
import { CIVS, PLAYABLE_CIVS, type CivDef, type CivId } from './game/civs';
import { HUMAN_SLOT } from './game/config';
import { CLASS_NAMES, COUNTER_RULES } from './game/counters';
import { UPGRADES, UPGRADE_BY_ID, type UpgradeId } from './game/economy';
import { Rng } from './game/rng';
import { Simulation, type SimEvent } from './game/sim';
import { MatchController } from './match';
import { Renderer3D } from './render3d/Renderer3D';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let selectedCiv: CivId | null = null;
let renderer: Renderer3D | null = null;
let match: MatchController | null = null;
let hudTimer: number | undefined;
let log: string[] = [];
let spectating = false;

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

function startMatch(civId: CivId): void {
  stopMatch();
  const seed = Date.now() >>> 0;
  const others = new Rng(seed).shuffle(PLAYABLE_CIVS.filter((c) => c.id !== civId).map((c) => c.id));
  const civs: CivId[] = [];
  for (let slot = 0; slot < 4; slot++) civs.push(slot === HUMAN_SLOT ? civId : others.shift()!);

  match = new MatchController(new Simulation({ civs, humanSlot: HUMAN_SLOT, seed }));
  log = [];
  spectating = false;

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
  document.querySelectorAll<HTMLButtonElement>('.speed button').forEach((b) => {
    const s = Number(b.dataset.speed);
    b.classList.toggle('active', s === 0 ? match!.paused : !match!.paused && s === match!.speed);
  });
}

// ------------------------------------------------------------------ HUD

function ordinal(n: number): string {
  return `${n}${['th', 'st', 'nd', 'rd'][n] ?? 'th'}`;
}

function fmtTime(sec: number): string {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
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
          <div class="meta">Castle: ${status}<br>Units: ${sim.unitCount(p.slot)} · Kills: ${p.kills}<br>Tier ${p.levels.tier + 1} · Attack ${p.levels.attack} · Armor ${p.levels.armor}</div>
        </div>`;
    })
    .join('');

  $('hud-log').innerHTML = log.map((l) => `<li>${l}</li>`).join('');
}

// ------------------------------------------------------------------ magazin (upgrade-uri)

/**
 * Butoanele de upgrade sunt create o singură dată pe meci și apoi doar actualizate.
 * (Dacă le-am reconstrui la fiecare actualizare a HUD-ului, click-urile s-ar pierde.)
 */
const shopButtons = new Map<UpgradeId, HTMLButtonElement>();

function buildShop(): void {
  const shop = $('hud-shop');
  shop.innerHTML = '';
  shopButtons.clear();
  for (const up of UPGRADES) {
    const b = document.createElement('button');
    b.className = 'upgrade';
    b.dataset.id = up.id;
    b.innerHTML = `
      <span class="up-top"><b>${up.name}</b><span class="up-cost"></span></span>
      <span class="up-desc"></span>
      <span class="up-level"></span>`;
    b.addEventListener('click', () => buyUpgrade(up.id));
    shop.appendChild(b);
    shopButtons.set(up.id, b);
  }
  updateShop();
}

function buyUpgrade(id: UpgradeId): void {
  if (!match) return;
  const me = match.sim.players.find((p) => p.isHuman);
  if (me && match.sim.buy(me.slot, id)) updateHud();
}

function updateShop(): void {
  if (!match) return;
  const sim = match.sim;
  const me = sim.players.find((p) => p.isHuman);
  if (!me) return;
  for (const [id, b] of shopButtons) {
    const def = UPGRADE_BY_ID[id];
    const level = me.levels[id];
    const cost = sim.upgradeCost(me.slot, id);
    const maxed = level >= def.maxLevel;
    setText(b.querySelector('.up-cost')!, maxed ? 'MAX' : cost === null ? '-' : `${cost} g`);
    setText(b.querySelector('.up-desc')!, maxed ? 'Fully upgraded.' : def.describe(level, me.civ));
    setText(b.querySelector('.up-level')!, id === 'tier' ? `Tier ${level + 1} / ${def.maxLevel + 1}` : `Level ${level} / ${def.maxLevel}`);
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
    } else if (e.type === 'gameOver') {
      const winner = sim.players[e.winner];
      pushLog(`${fmtTime(sim.time)} – The ${winner.civ.name} win the game!`);
      const human = sim.players.find((p) => p.isHuman)!;
      if (winner.isHuman) {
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

function showOverlay(title: string, text: string, canSpectate: boolean): void {
  if (spectating && canSpectate) return;
  $('overlay-title').textContent = title;
  $('overlay-text').textContent = text;
  $('btn-spectate').classList.toggle('hidden', !canSpectate);
  $('overlay').classList.remove('hidden');
}

// ------------------------------------------------------------------ inițializare

// Doar în modul de dezvoltare (npm run dev): acces la meciul curent și la grafică din consola browserului.
if (import.meta.env.DEV) Object.assign(window, { ec: () => match, ecr: () => renderer });

renderMenu();
document.querySelectorAll('.counter-rules').forEach((el) => (el.textContent = COUNTER_RULES));

$('btn-start').addEventListener('click', () => selectedCiv && startMatch(selectedCiv));
$('btn-menu').addEventListener('click', showMenu);
$('btn-again').addEventListener('click', showMenu);
$('btn-spectate').addEventListener('click', () => {
  spectating = true;
  $('overlay').classList.add('hidden');
});
document.querySelectorAll<HTMLButtonElement>('.speed button').forEach((b) =>
  b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))),
);

document.addEventListener('keydown', (e) => {
  if (!match || $('play').classList.contains('hidden')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    setSpeed(0);
  } else if (e.key === '1') setSpeed(1);
  else if (e.key === '2') setSpeed(2);
  else if (e.key === '3') setSpeed(4);
});
