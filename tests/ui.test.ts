// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLAYABLE_CIVS, type HeroIndex } from '../src/game/civs';
import { HUMAN_SLOT } from '../src/game/config';
import { UPGRADE_BY_ID } from '../src/game/economy';
import { HERO } from '../src/game/heroes';
import { Simulation } from '../src/game/sim';
import type { MatchLike } from '../src/match';
import { encodeSnapshot, type ClientMsg, type LobbySlot, type ServerMsg } from '../src/net/protocol';
import { fmtTime, renderStats } from '../src/stats';

// Interfața adevărată (index.html și src/main.ts), pornită într-o pagină simulată. Lipsesc doar cele patru lucruri care
// nu merg fără browser: scena 3D, descărcarea modelelor, conexiunea la server și service worker-ul. Pagina simulată nu
// așază nimic pe ecran, deci cum arată (mărimi, culori, ce încape) se verifică tot cu capturi.

const fake = vi.hoisted(() => ({
  /** Ce a cerut interfața de la scena 3D a fiecărui meci pornit, în ordine. */
  scenes: [] as { detailed: boolean[]; selected: unknown[]; disposed: boolean; effects: { enabled: boolean } }[],
  models: 'ready' as 'ready' | 'loading' | 'missing',
  preloads: 0,
  modelsChanged: () => {},
  sent: [] as unknown[],
  receive: (_msg: unknown) => {},
  sw: {} as { onOfflineReady(): void; onNeedReload(): void },
}));

vi.mock('../src/render3d/Renderer3D', () => ({
  Renderer3D: class {
    detailed: boolean[] = [];
    selected: unknown[] = [];
    disposed = false;
    effects = { enabled: false };
    zoomedOut = false;
    cameBack = false;
    constructor() {
      fake.scenes.push(this);
    }
    setDetailed(on: boolean) {
      this.detailed.push(on);
    }
    selectBuilding(b: unknown) {
      this.selected.push(b);
    }
    dispose() {
      this.disposed = true;
    }
    hintBuildings() {}
    shake() {}
    showHeroAbility() {}
    showWrath() {}
  },
}));
vi.mock('../src/render3d/models/library', () => ({
  preloadModels: () => void fake.preloads++,
  modelsStatus: () => fake.models,
  onModelsChange: (fn: () => void) => void (fake.modelsChanged = fn),
}));
vi.mock('../src/net/client', () => ({
  playerToken: () => 'token',
  MpClient: class {
    connected = false;
    constructor(onMessage: (msg: unknown) => void) {
      fake.receive = onMessage;
    }
    send(msg: unknown) {
      fake.sent.push(msg);
    }
    close() {}
  },
}));
vi.mock('virtual:pwa-register', () => ({ registerSW: (opts: typeof fake.sw) => void (fake.sw = opts) }));

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const hidden = (id: string) => $(id).classList.contains('hidden');
/** O tastă apăsată undeva în pagină. Întoarce `false` dacă jocul a oprit ce face browserul cu ea. */
const key = (code: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { code, key: /^(Key|Digit)/.test(code) ? code.slice(-1).toLowerCase() : code, bubbles: true, cancelable: true, ...init }),
  );
const slide = (id: string, value: number) => {
  $<HTMLInputElement>(id).value = String(value);
  $(id).dispatchEvent(new Event('input', { bubbles: true }));
};

/** Meciul de acum (`window.ec`, pe care main.ts îl pune doar în dezvoltare și în teste). */
const game = () => (window as unknown as { ec: () => MatchLike | null }).ec();
const me = () => game()!.sim.players[HUMAN_SLOT];
const scene = () => fake.scenes[fake.scenes.length - 1];
/** HUD-ul se actualizează singur de 5 ori pe secundă; aici trecem timpul cu mâna. */
const tickHud = () => vi.advanceTimersByTime(200);
const card = (name: string) => [...$('hud-shop').querySelectorAll<HTMLElement>('.upgrade')].find((c) => c.querySelector('.up-name b')!.textContent === name)!;
/** Cardul unuia dintre cei doi eroi ai jucătorului, la baraca aleasă. */
const heroCard = (hero: HeroIndex = 0) => card(`Send ${me().civ.heroes[hero].short}`);
const speedOn = () => document.querySelector('.speed .active')!.textContent;
/** Alege o clădire cu tasta ei și așteaptă cât panoul, care poate aluneca spre ea, nu primește apăsări. */
const pickBuilding = (code: string) => {
  key(code);
  vi.advanceTimersByTime(700);
};
const logLines = () => $('hud-log').textContent;
const pickCiv = (i = 0) => document.querySelectorAll<HTMLButtonElement>('.civ-pick')[i].click();
function play(): void {
  pickCiv();
  $('btn-start').click();
}

const reload = vi.fn();
/** Cum arată butonul de start la deschiderea paginii, înainte ca vreun test să aleagă un imperiu. */
let startAtOpen: { text: string | null; disabled: boolean };

beforeAll(async () => {
  vi.useFakeTimers();
  // Calea pornește din rădăcina repo-ului, de unde rulează vitest: în pagina simulată, import.meta.url nu e un fișier.
  const html = readFileSync('index.html', 'utf8');
  const page = new DOMParser().parseFromString(html, 'text/html');
  page.querySelectorAll('script').forEach((script) => script.remove()); // main.ts se pornește mai jos, după ce e gata pagina
  document.body.replaceChildren(...page.body.childNodes);
  Object.defineProperty(window.navigator, 'serviceWorker', { value: {}, configurable: true });
  // Pagina simulată nu măsoară nimic; cu mărimea 0, o iconiță „i” ar părea dispărută de pe ecran.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10));
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
  await import('../src/main');
  startAtOpen = { text: $('btn-start').textContent, disabled: $<HTMLButtonElement>('btn-start').disabled };
});

beforeEach(() => {
  // Înapoi în meniu, cu ferestrele închise, sunetul pornit și grafica realistă, oricum s-ar fi terminat testul dinainte.
  for (const id of ['set-close', 'help-close', 'btn-menu']) $(id).click();
  key('Escape');
  if ($('hud-sound').getAttribute('aria-pressed') === 'true') $('hud-sound').click();
  for (const on of ['[data-graphics="realistic"]:not(.active)', '#set-effects:not(:checked)']) document.querySelector<HTMLElement>(on)?.click();
  Object.assign(fake, { models: 'ready', sent: [] });
  reload.mockClear();
});

describe('pagina și codul', () => {
  it('fiecare element căutat după id în cod există în index.html', () => {
    const html = readFileSync('index.html', 'utf8');
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const file of ['main', 'settings', 'fortress']) {
      const code = readFileSync(`src/${file}.ts`, 'utf8');
      const used = [...code.matchAll(/\$(?:<\w+>)?\('([\w-]+)'\)/g)].map((m) => m[1]);
      expect(used.length, file).toBeGreaterThan(5);
      expect(used.filter((id) => !ids.has(id)), file).toEqual([]);
    }
  });
});

describe('meniul', () => {
  it('arată cele patru imperii, fără cel de test, și pornește abia după ce alegi unul', () => {
    const names = [...document.querySelectorAll('.civ-card h3')].map((h) => h.textContent);
    expect(names).toEqual(PLAYABLE_CIVS.map((c) => c.name));
    expect(startAtOpen).toEqual({ text: 'Choose your empire', disabled: true });

    pickCiv(2);
    expect($('btn-start').textContent).toBe('Start game');
    expect($<HTMLButtonElement>('btn-start').disabled).toBe(false);
    expect([...document.querySelectorAll('.civ-pick')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false']);

    $('btn-start').click();
    expect(me().civ.id).toBe(PLAYABLE_CIVS[2].id);
    expect([hidden('menu'), hidden('play')]).toEqual([true, false]);
  });

  it('„Main menu” oprește meciul și scena lui', () => {
    play();
    const { length } = fake.scenes;
    $('btn-menu').click();
    expect(game()).toBeNull();
    expect(scene().disposed).toBe(true);
    expect([hidden('menu'), hidden('play')]).toEqual([false, true]);
    tickHud();
    expect(fake.scenes).toHaveLength(length);
  });

  it('cine doar privește nu vede aurul și magazinul, iar F, R și tastele clădirilor nu fac nimic', () => {
    $('btn-watch').click();
    expect(game()!.localSlot).toBe(-1);
    expect([hidden('hud-economy'), hidden('hud-watch')]).toEqual([true, false]);
    for (const p of game()!.sim.players) Object.assign(p, { reinforceReadyAt: 0, wrathReadyAt: 0 });
    for (const code of ['KeyF', 'KeyR', 'KeyC']) key(code);
    tickHud();
    expect(game()!.sim.players.every((p) => p.reinforcements === 0 && p.wrathReadyAt === 0)).toBe(true);
    expect(scene().selected).toEqual([]);
    expect($('hud-players').textContent).not.toContain('(You)');
  });

  it('„How to play” ține restul paginii pe loc, iar la închidere focusul se întoarce pe buton', () => {
    $('btn-how').focus();
    $('btn-how').click();
    expect(hidden('help-modal')).toBe(false);
    expect($('menu').inert).toBe(true);
    expect($('help-modal').contains(document.activeElement)).toBe(true);

    key('Escape', {}, document.activeElement!);
    expect(hidden('help-modal')).toBe(true);
    expect($('menu').inert).toBe(false);
    expect(document.activeElement).toBe($('btn-how'));
  });
});

describe('panoul meciului', () => {
  beforeEach(play);

  it('un card cumpără exact o dată, la prețul scris pe el, și doar dacă ai destul aur', () => {
    const cost = UPGRADE_BY_ID.attack.cost(0);
    const attack = card(UPGRADE_BY_ID.attack.name);
    me().gold = cost - 1;
    tickHud();
    expect(attack.querySelector('.up-cost')!.textContent).toBe(`${cost} g`);
    expect(attack.getAttribute('aria-disabled')).toBe('true');
    attack.click();
    expect(me().levels.attack).toBe(0);

    me().gold = cost + 5;
    tickHud();
    expect(attack.getAttribute('aria-disabled')).toBe('false');
    attack.click();
    expect(me().levels.attack).toBe(1);
    expect($('hud-gold').textContent).toBe('5');
    expect(attack.querySelector('.up-level')!.textContent).toContain('Level 1 /');
  });

  it('la „i”-ul unui card se deschide explicația, fără să se cumpere nimic', () => {
    me().gold = 5000;
    tickHud();
    const icon = card(UPGRADE_BY_ID.attack.name).querySelector<HTMLElement>('.info')!;
    icon.click();
    expect(me().gold).toBe(5000);
    expect($('info-pop').hidden).toBe(false);
    expect($('info-pop').textContent).toBe(icon.querySelector('.info-body')!.textContent);

    key('Escape');
    expect($('info-pop').hidden).toBe(true);
    expect(icon.getAttribute('aria-expanded')).toBe('false');
  });

  it('pe telefon, atingerea care închide o explicație nu cumpără cardul de sub deget; următoarea da', () => {
    me().gold = 5000;
    tickHud();
    const attack = card(UPGRADE_BY_ID.attack.name);
    const tap = (el: HTMLElement) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
      el.click();
    };
    tap(card(UPGRADE_BY_ID.armor.name).querySelector<HTMLElement>('.info')!);
    tap(attack);
    expect($('info-pop').hidden).toBe(true);
    expect(me().levels.attack).toBe(0);
    tap(attack);
    expect(me().levels.attack).toBe(1);
  });

  it('X, C, V, B aleg clădirea și aici, și pe hartă; Ctrl+C rămâne al browserului', () => {
    const chosen = () => $('fort-tabs').querySelector('[aria-selected="true"]')!.textContent;
    expect(chosen()).toBe('Castle');
    const seen = ['KeyC', 'KeyV', 'KeyB', 'KeyX'].map((code) => (key(code), chosen()));
    expect(seen).toEqual(['Left', 'Middle', 'Right', 'Castle']);
    expect(scene().selected).toHaveLength(5); // și castelul, ales la începutul meciului
    key('KeyC', { ctrlKey: true });
    expect(chosen()).toBe('Castle');
  });

  it('ce cumperi la o baracă rămâne la ea, iar eroul ales pleacă pe culoarul ei', () => {
    me().gold = 5000;
    pickBuilding('KeyC');
    card(UPGRADE_BY_ID.tier.name).click();
    const lane = scene().selected.at(-1) as number;
    expect(me().barracks.filter((b) => b.levels.tier === 1).map((b) => b.lane)).toEqual([lane]);

    const gold = me().gold;
    heroCard(1).click();
    tickHud();
    expect(me().gold).toBe(gold - HERO.cost);
    expect(me().heroes.map((h) => h.bought)).toEqual([0, 1]);
    expect(heroCard(1).querySelector('.up-cost')!.textContent).toBe('In battle');
    expect(heroCard(1).querySelector('.up-level')!.textContent).toContain('on the left lane');
    expect(logLines()).toContain(`You sent ${me().civ.heroes[1].short} towards the ${game()!.sim.players[lane].name}.`);
  });

  it('un erou adus înapoi înainte de vreme, pe mai mult aur, cere a doua apăsare; un dublu tap nu ajunge', () => {
    pickBuilding('KeyC');
    me().gold = 5000;
    me().heroes[0].readyAt = game()!.sim.time + 60; // a murit: mai sunt 60 s de așteptat
    tickHud();
    const price = HERO.cost + 60 * HERO.revivePerSecond;
    expect(heroCard().querySelector('.up-cost')!.textContent).toBe(`${price} g`);

    heroCard().click();
    heroCard().click();
    expect(me().gold).toBe(5000);
    expect(heroCard().querySelector('.up-level')!.textContent).toBe(`Press again to pay ${price} g`);
    vi.advanceTimersByTime(400);
    heroCard().click();
    expect(me().gold).toBe(5000 - price);

    // Celălalt erou e gata, la prețul obișnuit: pleacă din prima.
    heroCard(1).click();
    expect(me().gold).toBe(5000 - price - HERO.cost);
  });

  it('o baracă distrusă vinde doar reclădirea, și abia după o clipă, ca un click pornit înainte să nu cumpere altceva', () => {
    pickBuilding('KeyC');
    game()!.sim.debugDestroy(me().barracks.find((b) => b.lane === scene().selected.at(-1))!, (HUMAN_SLOT + 1) % 4);
    me().gold = 5000;
    tickHud();
    expect($('fort-health').textContent).toBe('Destroyed');
    expect([0, 1].map((i) => heroCard(i as HeroIndex).classList.contains('hidden'))).toEqual([true, true]);
    const rebuild = card('Rebuild Barracks');
    expect(rebuild.classList.contains('hidden')).toBe(false);
    expect($('map-note').textContent).toContain('destroyed your left barracks');

    rebuild.click();
    expect(me().gold).toBe(5000);
    vi.advanceTimersByTime(600);
    rebuild.click();
    expect(me().gold).toBeLessThan(5000);
    expect($('fort-health').textContent).toMatch(/^Ready in \d+s$/);
  });

  it('Space oprește și pornește jocul, 1 / 2 / 3 schimbă viteza', () => {
    expect(speedOn()).toBe('1x');
    expect(key('Space')).toBe(false); // altfel browserul ar derula pagina
    expect([game()!.paused, speedOn()]).toEqual([true, 'Pause']);
    key('Digit3');
    expect([game()!.paused, game()!.speed, speedOn()]).toEqual([false, 4, '4x']);
    key('Digit2');
    expect([game()!.speed, speedOn()]).toEqual([2, '2x']);
  });

  it('Reinforcements pornește cu R și apoi se reîncarcă', () => {
    key('KeyR'); // la începutul meciului încă nu e gata
    expect(me().reinforcements).toBe(0);
    me().reinforceReadyAt = 0;
    tickHud();
    expect($('hud-reinforce-cd').textContent).toBe('READY');
    key('KeyR');
    tickHud();
    expect(me().reinforcements).toBe(1);
    expect($('hud-reinforce-cd').textContent).toMatch(/^\d+s$/);
    expect(logLines()).toContain('You sent an extra wave');
    $('hud-reinforce').click();
    expect(me().reinforcements).toBe(1);
  });

  it('formațiile: fereastra se închide după ce alegi, iar jurnalul spune ce ai ales', () => {
    game()!.sim.debugFormations();
    tickHud();
    expect(hidden('formation-modal')).toBe(false);
    $('formation-options').querySelector<HTMLButtonElement>('[data-pick="gold"]')!.click();
    expect(game()!.sim.formationChoice?.picks[HUMAN_SLOT] ?? 'gold').toBe('gold');
    // Calculatoarele aleg la pasul următor al simulării.
    for (let i = 0; i < 300 && game()!.sim.formationChoice; i++) game()!.sim.step(1 / 30);
    tickHud();
    expect(hidden('formation-modal')).toBe(true);
    expect(logLines()).toContain('You: War Chest');
  });

  it('când îți cade castelul poți privi mai departe, iar la final afli cine a câștigat', () => {
    const { sim } = game()!;
    const [winner, ...others] = sim.players.filter((p) => p.slot !== HUMAN_SLOT);
    sim.debugDestroy(me().castle, winner.slot);
    tickHud();
    expect($('overlay-title').textContent).toBe('Defeat!');
    expect($('overlay-text').textContent).toBe(`Your castle was destroyed by the ${winner.name}. You finished 4th of 4.`);
    $('btn-spectate').click();
    expect(hidden('overlay')).toBe(true);
    expect(hidden('fort-fallen')).toBe(false);

    for (const p of others) sim.debugDestroy(p.castle, winner.slot);
    tickHud();
    expect($('overlay-text').textContent).toBe(`The ${winner.name} win. You finished 4th of 4.`);
    expect(hidden('btn-spectate')).toBe(true);
  });
});

describe('ferestrele peste meci', () => {
  beforeEach(play);

  it.each([
    ['pornit', false],
    ['deja pe pauză', true],
  ])('Statistics și Settings opresc jocul cât sunt deschise și îl lasă cum era (%s)', (_name, paused) => {
    if (paused) key('Space');
    key('KeyT');
    expect([hidden('overlay'), game()!.paused]).toEqual([false, true]);
    expect($('overlay-title').textContent).toBe('Statistics');
    me().reinforceReadyAt = 0;
    key('Space');
    key('KeyR');
    expect([game()!.paused, me().reinforcements]).toEqual([true, 0]);
    key('Escape');
    expect([hidden('overlay'), game()!.paused]).toEqual([true, paused]);

    $('btn-settings').click();
    expect([hidden('settings-modal'), game()!.paused]).toEqual([false, true]);
    key('Space');
    key('KeyR');
    expect([game()!.paused, me().reinforcements]).toEqual([true, 0]);
    key('Escape');
    expect([hidden('settings-modal'), game()!.paused]).toEqual([true, paused]);
  });

  it('grafica aleasă se schimbă pe loc în scenă și se ține minte', () => {
    $('btn-settings').click();
    const look = (name: string) => document.querySelector<HTMLButtonElement>(`[data-graphics="${name}"]`)!;
    look('classic').click();
    expect(scene().detailed.at(-1)).toBe(false);
    expect(look('classic').getAttribute('aria-pressed')).toBe('true');
    $('set-effects').click();
    expect(scene().effects.enabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('ec-graphics')!)).toEqual({ effects: false, models: false });

    look('realistic').click();
    $('set-effects').click();
    expect([scene().detailed.at(-1), scene().effects.enabled]).toEqual([true, true]);
    expect(JSON.parse(localStorage.getItem('ec-graphics')!)).toEqual({ effects: true, models: true });
  });

  it('dacă modelele nu s-au descărcat, fereastra o spune, iar „Realistic” apăsat din nou mai încearcă', () => {
    $('btn-settings').click();
    expect($('set-graphics-note').textContent).toBe('');
    fake.models = 'missing';
    fake.modelsChanged();
    expect($('set-graphics-note').textContent).toContain('Could not download');
    const before = fake.preloads;
    document.querySelector<HTMLButtonElement>('[data-graphics="realistic"]')!.click();
    expect(fake.preloads).toBe(before + 1);
  });
});

describe('sunetul', () => {
  it('M, butonul și căsuța arată mereu același lucru, iar mutarea unui volum pornește sunetul', () => {
    $('btn-settings-menu').click();
    const mute = $<HTMLInputElement>('set-mute');
    const shown = () => [mute.checked, $('hud-sound').textContent];
    expect(shown()).toEqual([false, '🔊']);
    key('KeyM');
    expect(shown()).toEqual([true, '🔇']);
    mute.click();
    expect(shown()).toEqual([false, '🔊']);
    $('hud-sound').click();
    expect(shown()).toEqual([true, '🔇']);
    slide('set-music', 30);
    expect(shown()).toEqual([false, '🔊']);
    expect(JSON.parse(localStorage.getItem('ec-audio')!)).toMatchObject({ music: 0.3, muted: false });
  });

  it('M scris în numele jucătorului nu oprește sunetul', () => {
    $('btn-mp').click();
    key('KeyM', {}, $('mp-name'));
    expect($('hud-sound').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('ce ține minte browserul', () => {
  it.each(['{stricat', 'null', '[]', '{"effects":"da","models":1}'])('setări de grafică nefolosibile (%s) nu opresc jocul', async (saved) => {
    const { loadGraphics } = await import('../src/settings');
    localStorage.setItem('ec-graphics', saved);
    expect(loadGraphics()).toEqual({ effects: true, models: true });
  });
});

describe('aplicația instalabilă', () => {
  it('butonul de instalare apare doar când browserul o permite, iar mesajul spune când merge offline', () => {
    $('btn-settings-menu').click();
    expect(hidden('set-install')).toBe(true);
    expect($('set-offline').textContent).toContain('Getting ready');
    const prompt = Object.assign(new Event('beforeinstallprompt'), { prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome: 'accepted' }) });
    window.dispatchEvent(prompt);
    fake.sw.onOfflineReady();
    expect(hidden('set-install')).toBe(false);
    expect($('set-offline').textContent).toContain('Ready to play offline');
    $('set-install').click();
    expect(prompt.prompt).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('appinstalled'));
    expect(hidden('set-install')).toBe(true);
    expect($('set-offline').textContent).toContain('Installed as an app');
  });

  it('o versiune nouă nu reîncarcă pagina în mijlocul meciului, ci la întoarcerea în meniu', () => {
    play();
    fake.sw.onNeedReload();
    expect(reload).not.toHaveBeenCalled();
    $('btn-menu').click();
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('camera de multiplayer', () => {
  const ROOM = '12345678-1234-4234-8234-123456789abc';
  const HTML = '<img src=x onerror=alert(1)>';
  const slot = (name: string, civ: LobbySlot['civ'] = null): LobbySlot => ({ name, civ, connected: true, results: false });
  const lobby = (slots: (LobbySlot | null)[], you = 0, host = 0) => fake.receive({ t: 'lobby', room: ROOM, you, host, started: false, slots } satisfies ServerMsg);
  const sent = (t: ClientMsg['t']) => (fake.sent as ClientMsg[]).filter((m) => m.t === t);

  beforeEach(() => $('btn-mp').click());

  it('un cod greșit primește o explicație și nu pleacă spre server', () => {
    $<HTMLInputElement>('mp-code').value = 'abc';
    $('mp-join').click();
    expect($('mp-status').textContent).toContain('not a valid room code');
    $<HTMLInputElement>('mp-code').value = `  ${ROOM.toUpperCase()} `;
    key('Enter', { key: 'Enter' }, $('mp-code'));
    expect(sent('join')).toEqual([{ t: 'join', room: ROOM, name: 'Player', token: 'token' }]);
  });

  it('numele celorlalți se arată ca text, nu ca HTML', () => {
    lobby([slot('Ana'), slot(HTML, 'daci'), null, null]);
    expect($('mp-lobby').querySelector('img')).toBeNull();
    expect($('mp-slots').textContent).toContain(HTML);
    expect($('mp-civs').textContent).toContain(`Also chosen by ${HTML}`);
  });

  it('doar gazda poate porni meciul, iar ceilalți văd pe cine așteaptă', () => {
    lobby([slot('Ana'), slot('Dan'), null, null], 0);
    expect(hidden('mp-start')).toBe(false);
    expect($('mp-wait').textContent).toContain('2 of 4 players in the room, the computer will play the other 2');
    $('mp-start').click();
    expect(sent('start')).toHaveLength(1);
    lobby([slot('Ana'), slot('Dan'), null, null], 1);
    expect(hidden('mp-start')).toBe(true);
    expect($('mp-wait').textContent).toBe('Waiting for Ana to start the game…');
  });

  it('imperiul ales se trimite la server, iar apăsat din nou revine la întâmplare', () => {
    lobby([slot('Ana', 'romani'), null, null, null]);
    fake.sent = [];
    const button = (civ: string) => $('mp-civs').querySelector<HTMLButtonElement>(`[data-civ="${civ}"]`)!;
    button('vikingi').click();
    button('romani').click();
    expect(sent('civ')).toEqual([
      { t: 'civ', civ: 'vikingi' },
      { t: 'civ', civ: null },
    ]);
  });
});

describe('revanșa în multiplayer', () => {
  const ROOM = '12345678-1234-4234-8234-123456789abc';
  const slot = (name: string, results = true, connected = true): LobbySlot => ({ name, civ: null, connected, results });
  const lobby = (slots: (LobbySlot | null)[], started = false) => fake.receive({ t: 'lobby', room: ROOM, you: 0, host: 1, started, slots } satisfies ServerMsg);
  const requests = () => (fake.sent as ClientMsg[]).filter((m) => m.t === 'rematch' || m.t === 'join').map((m) => m.t);
  const buttons = () => [...$('overlay-foot').querySelectorAll('button')].filter((b) => !b.classList.contains('hidden')).map((b) => b.textContent);
  let server: Simulation;

  /** Ana (în acest browser) și Bogdan, într-un meci care abia începe. */
  function start(): void {
    server = new Simulation({ civs: ['daci', 'romani', 'vikingi', 'egipteni'], humanSlot: -1, humanSlots: [0, 1], seed: 3 });
    const snap = encodeSnapshot(server, [true, true, false, false], [], []);
    fake.receive({
      t: 'start', room: ROOM, you: 0, civs: server.players.map((p) => p.civ.id), humans: [0, 1], names: ['Ana', 'Bogdan', null, null], history: server.history, snap,
    } satisfies ServerMsg);
  }
  /** Cad castelele acestor jucători, iar browserul află. */
  function fall(slots: number[], rematch = false): void {
    for (const s of slots) server.debugDestroy(server.players[s].castle, 3);
    const snap = encodeSnapshot(server, [true, true, false, false], server.takeEvents(), []);
    fake.receive({ ...snap, ...(rematch ? { rematch } : {}) } satisfies ServerMsg);
  }

  beforeEach(start);

  it('la final rămâi la rezultate, vezi cine te așteaptă și te întorci în aceeași cameră', () => {
    fall([2, 1, 0]);
    lobby([slot('Ana'), slot('Bogdan'), null, null]);
    tickHud();
    expect($('overlay-title').textContent).toBe('Game over');
    expect(buttons()).toEqual(['Rematch', 'Main menu']);
    lobby([slot('Ana'), slot('Bogdan', false), null, null]);
    expect($('overlay-room').textContent).toBe('Bogdan is waiting in the room.');
    lobby([slot('Ana'), slot('Bogdan', false), null, null], true);
    expect($('overlay-room').textContent).toContain('The rematch has started');
    expect(buttons()).toEqual(['Join the rematch', 'Main menu']);
    lobby([slot('Ana'), null, null, null]);
    expect($('overlay-room').textContent).toContain('Everyone else left the room');

    $('btn-rematch').click();
    expect(requests()).toEqual(['rematch']);
    lobby([slot('Ana', false), null, null, null]);
    expect([hidden('overlay'), hidden('play'), hidden('mp-lobby')]).toEqual([true, true, false]);
  });

  it('în cameră scrie cine e încă la rezultate și cui i-a căzut conexiunea', () => {
    fall([2, 1, 0]);
    lobby([slot('Ana', false), slot('Bogdan'), slot('Dan', true, false), null]);
    expect($('mp-slots').textContent).toMatch(/Bogdan[^]*Still at the results[^]*Dan[^]*Connection lost/);
    fake.receive({ t: 'lobby', room: ROOM, you: 0, host: 0, started: false, slots: [slot('Ana', false), slot('Bogdan'), slot('Dan', true, false), null] } satisfies ServerMsg);
    expect($('mp-wait').textContent).toBe(
      'Bogdan is still at the results. Dan lost connection. If you start now, the computer plays for them until they join.',
    );
  });

  it('eliminat înainte de final, primești revanșa abia când mai joacă doar calculatoarele', () => {
    fall([0]);
    tickHud();
    expect(buttons()).toEqual(['Keep watching', 'Main menu']);
    $('btn-spectate').click();
    fall([1], true);
    tickHud();
    // Cel care privea e anunțat o dată; dacă privește mai departe, butonul rămâne în panou.
    expect($('overlay-title').textContent).toBe('All players are out');
    expect(buttons()).toEqual(['Keep watching', 'Rematch', 'Main menu']);
    $('btn-spectate').click();
    tickHud();
    expect([hidden('overlay'), hidden('hud-rematch')]).toEqual([true, false]);
    // Bogdan nu mai vrea să privească: meciul se oprește și la Ana, cu numele lui.
    lobby([slot('Ana'), slot('Bogdan', false), null, null]);
    expect($('overlay-title').textContent).toBe('Match ended');
    expect($('overlay-text').textContent).toBe('Bogdan chose a rematch. You finished 4th of 4.');
    expect($('overlay-stats').textContent).toContain('Unfinished');
    // Meciul următor începe fără butonul rămas din cel dinainte.
    start();
    tickHud();
    expect(hidden('hud-rematch')).toBe(true);
  });

  it('în singleplayer, finalul rămâne cu „New game”', () => {
    play();
    for (const p of game()!.sim.players) if (p.slot !== HUMAN_SLOT) game()!.sim.debugDestroy(p.castle, HUMAN_SLOT);
    tickHud();
    expect($('overlay-title').textContent).toBe('Victory!');
    expect(buttons()).toEqual(['New game']);
    expect(hidden('overlay-room')).toBe(true);
  });
});

describe('statisticile', () => {
  const root = document.createElement('div');
  const cells = (label: string) => {
    const row = [...root.querySelectorAll('tbody tr')].find((r) => r.querySelector('th')!.textContent === label)!;
    return [...row.querySelectorAll('td')].map((td) => ({ text: td.textContent, best: td.classList.contains('best') }));
  };
  const sim = new Simulation({ civs: ['romani', 'daci', 'egipteni', 'vikingi'], humanSlot: 0, seed: 7 });
  beforeAll(() => {
    for (let i = 0; i < 30 * 30; i++) sim.step(1 / 30);
  });

  it('timpul se scrie cu minute și secunde', () => {
    expect([0, 9.9, 60, 725].map(fmtTime)).toEqual(['0:00', '0:09', '1:00', '12:05']);
  });

  it('tabelul evidențiază cea mai bună valoare, dar nu și când toți sunt la egal', () => {
    sim.players.forEach((p, i) => Object.assign(p, { kills: [3, 1234, 7, 7][i], unitsLost: [5, 2, 9, 2][i] }));
    renderStats(root, sim);
    expect(cells('Kills')).toEqual([
      { text: '3', best: false },
      { text: '1,234', best: true },
      { text: '7', best: false },
      { text: '7', best: false },
    ]);
    expect(cells('Units lost').map((c) => c.best)).toEqual([false, true, false, true]); // aici câștigă cel mai mic
    expect(cells('Castles destroyed').some((c) => c.best)).toBe(false);
    expect(cells('Place').map((c) => c.text)).toEqual(Array(4).fill('Still fighting'));
  });

  it('numele jucătorilor din multiplayer se arată ca text, nu ca HTML', () => {
    renderStats(root, sim, (s) => (s === 1 ? '<img src=x>' : ''));
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('thead')!.textContent).toContain('(<img src=x>)');
  });

  it('graficul are câte o linie de jucător și se schimbă după ce alegi altă măsură', () => {
    renderStats(root, sim);
    const pane = (name: string) => root.querySelector(`[data-pane="${name}"]`)!.classList.contains('hidden');
    expect([pane('summary'), pane('chart')]).toEqual([false, true]);
    root.querySelector<HTMLButtonElement>('[data-tab="chart"]')!.click();
    expect([pane('summary'), pane('chart')]).toEqual([true, false]);

    expect(root.querySelectorAll('.series')).toHaveLength(4);
    expect(root.querySelector('svg')!.outerHTML).not.toMatch(/NaN|Infinity|undefined/);
    root.querySelector<HTMLButtonElement>('[data-metric="defenses"]')!.click();
    expect(root.querySelector('.chart-unit')!.textContent).toContain('health left');
    expect(root.querySelector('svg')!.getAttribute('aria-label')).toBe('Defenses over time');
  });
});
