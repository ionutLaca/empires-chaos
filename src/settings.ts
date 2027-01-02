import type { AudioEngine } from './audio/audio';
import { showWindow } from './dom';
import { installApp, onPwaChange, pwa } from './pwa';
import { modelsStatus, onModelsChange, type ModelsStatus } from './render3d/models/library';

/** Setările de grafică, păstrate în browser. */
export interface GraphicsSettings {
  /** Strălucire, culori mai vii și vignetă (efectele de după randare). */
  effects: boolean;
  /** Grafica realistă: modelele 3D istorice. Fără ele e cea clasică: forme simple, mai ușoare pentru un telefon slab. */
  models: boolean;
}

const GRAPHICS_KEY = 'ec-graphics';

export function loadGraphics(): GraphicsSettings {
  try {
    const s = JSON.parse(localStorage.getItem(GRAPHICS_KEY) ?? '{}') as Partial<GraphicsSettings>;
    return { effects: s.effects !== false, models: s.models !== false };
  } catch {
    return { effects: true, models: true };
  }
}

function saveGraphics(g: GraphicsSettings): void {
  try {
    localStorage.setItem(GRAPHICS_KEY, JSON.stringify(g));
  } catch {
    // Fără localStorage, setarea ține până închizi pagina.
  }
}

/** Ce scrie sub alegerea graficii, când e aleasă cea realistă și modelele nu sunt încă aici. */
const MODELS_NOTE: Record<ModelsStatus, string> = {
  ready: '',
  loading: 'Downloading the realistic graphics…',
  missing: 'Could not download the realistic graphics, so you see the classic ones for now. Press Realistic to try again.',
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * Fereastra „Settings”: volumul muzicii și al efectelor, grafica (clasică sau realistă) și efectele vizuale, jocul
 * offline / instalarea și (cu `?debug`) butonul panoului de debug. Se deschide din meniu și din panoul meciului.
 */
export function initSettings(opts: {
  audio: AudioEngine;
  graphics: GraphicsSettings;
  /** S-a schimbat (sau, la grafica realistă, se cere din nou) alegerea `what` din `graphics`. */
  onGraphics: (what: keyof GraphicsSettings) => void;
  /** null = panoul de debug nu e disponibil (fără `?debug` în adresă). */
  openDebug: (() => void) | null;
  onOpen: () => void;
  onClose: () => void;
  /** Sunetul a fost oprit / pornit (tasta M, butonul 🔊, căsuța sau un volum din fereastră). */
  onMute: (muted: boolean) => void;
}): { open: () => void; close: () => void; isOpen: () => boolean; toggleMute: () => void } {
  const { audio, graphics } = opts;
  const modal = $('settings-modal');
  const music = $<HTMLInputElement>('set-music');
  const sfx = $<HTMLInputElement>('set-sfx');
  const mute = $<HTMLInputElement>('set-mute');
  /** Cele două butoane ale graficii, „classic” și „realistic”. */
  const looks = [...modal.querySelectorAll<HTMLButtonElement>('[data-graphics]')];
  const isRealistic = (b: HTMLButtonElement) => b.dataset.graphics === 'realistic';
  const effects = $<HTMLInputElement>('set-effects');
  const offline = $('set-offline');
  const install = $<HTMLButtonElement>('set-install');
  const debug = $<HTMLButtonElement>('set-debug');

  const sync = () => {
    music.value = String(Math.round(audio.settings.music * 100));
    sfx.value = String(Math.round(audio.settings.sfx * 100));
    mute.checked = audio.settings.muted;
    for (const b of looks) {
      const chosen = isRealistic(b) === graphics.models;
      b.classList.toggle('active', chosen);
      b.setAttribute('aria-pressed', String(chosen));
    }
    $('set-graphics-note').textContent = graphics.models ? MODELS_NOTE[modelsStatus()] : '';
    effects.checked = graphics.effects;
    const ready = pwa.installed
      ? 'Installed as an app.'
      : pwa.offlineReady
        ? 'Ready to play offline: single-player games now start without internet.'
        : 'Getting ready to play offline…';
    offline.textContent = `${ready} Multiplayer needs an internet connection.`;
    install.classList.toggle('hidden', !pwa.canInstall);
  };

  // Mutând un slider, sunetul pornește din nou: căsuța „Mute” se debifează singură, iar butonul 🔊 din meci află și el.
  const setVolume = (patch: { music: number } | { sfx: number }) => {
    const wasMuted = audio.settings.muted;
    audio.update({ ...patch, muted: false });
    mute.checked = false;
    if (wasMuted) opts.onMute(false);
  };
  music.addEventListener('input', () => setVolume({ music: Number(music.value) / 100 }));
  sfx.addEventListener('input', () => setVolume({ sfx: Number(sfx.value) / 100 }));
  mute.addEventListener('change', () => {
    audio.update({ muted: mute.checked });
    opts.onMute(mute.checked);
  });
  const change = (what: keyof GraphicsSettings, on: boolean) => {
    graphics[what] = on;
    saveGraphics(graphics);
    opts.onGraphics(what);
    sync();
  };
  for (const b of looks) {
    b.addEventListener('click', () => {
      // Dacă modelele nu s-au putut descărca, „Realistic” apăsat din nou mai încearcă o dată.
      const again = isRealistic(b) && modelsStatus() === 'missing';
      if (isRealistic(b) !== graphics.models || again) change('models', isRealistic(b));
    });
  }
  effects.addEventListener('change', () => change('effects', effects.checked));
  install.addEventListener('click', () => void installApp());
  debug.classList.toggle('hidden', !opts.openDebug);
  debug.addEventListener('click', () => {
    close();
    opts.openDebug?.();
  });
  $('set-close').addEventListener('click', () => close());
  // Click pe fundalul întunecat închide fereastra.
  modal.addEventListener('click', (e) => e.target === modal && close());
  // Cât e deschisă, tastele (săgețile pe un slider, WASD) nu ajung la joc și la cameră, oriunde ar fi focusul (de exemplu
  // după un click pe explicația unui „i”); Escape o închide.
  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') close();
    else if (e.code === 'KeyM' && !e.repeat) toggleMute();
  });
  onPwaChange(sync);
  onModelsChange(sync);

  const isOpen = () => !modal.classList.contains('hidden');
  const open = () => {
    if (isOpen()) return;
    sync();
    showWindow(modal, true);
    opts.onOpen();
  };
  const close = () => {
    if (!isOpen()) return;
    showWindow(modal, false);
    opts.onClose();
  };
  const toggleMute = () => {
    audio.toggleMute();
    sync();
    opts.onMute(audio.settings.muted);
  };
  return { open, close, isOpen, toggleMute };
}
