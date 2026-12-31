import type { AudioEngine } from './audio/audio';
import { showWindow } from './dom';
import { installApp, onPwaChange, pwa } from './pwa';

/** Setările de grafică, păstrate în browser. */
export interface GraphicsSettings {
  /** Strălucire, culori mai vii și vignetă (efectele de după randare). */
  effects: boolean;
}

const GRAPHICS_KEY = 'ec-graphics';

export function loadGraphics(): GraphicsSettings {
  try {
    const s = JSON.parse(localStorage.getItem(GRAPHICS_KEY) ?? '{}') as Partial<GraphicsSettings>;
    return { effects: s.effects !== false };
  } catch {
    return { effects: true };
  }
}

function saveGraphics(g: GraphicsSettings): void {
  try {
    localStorage.setItem(GRAPHICS_KEY, JSON.stringify(g));
  } catch {
    // Fără localStorage, setarea ține până închizi pagina.
  }
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * Fereastra „Settings”: volumul muzicii și al efectelor, efectele vizuale, jocul offline / instalarea
 * și (cu `?debug`) butonul panoului de debug. Se deschide din meniu și din panoul meciului.
 */
export function initSettings(opts: {
  audio: AudioEngine;
  graphics: GraphicsSettings;
  onGraphics: (g: GraphicsSettings) => void;
  /** null = panoul de debug nu e disponibil (fără `?debug` în adresă). */
  openDebug: (() => void) | null;
  onOpen: () => void;
  onClose: () => void;
  /** Sunetul a fost oprit / pornit (tasta M, butonul 🔊 sau căsuța din fereastră). */
  onMute: (muted: boolean) => void;
}): { open: () => void; close: () => void; isOpen: () => boolean; toggleMute: () => void } {
  const { audio, graphics } = opts;
  const modal = $('settings-modal');
  const music = $<HTMLInputElement>('set-music');
  const sfx = $<HTMLInputElement>('set-sfx');
  const mute = $<HTMLInputElement>('set-mute');
  const effects = $<HTMLInputElement>('set-effects');
  const offline = $('set-offline');
  const install = $<HTMLButtonElement>('set-install');
  const debug = $<HTMLButtonElement>('set-debug');

  const sync = () => {
    music.value = String(Math.round(audio.settings.music * 100));
    sfx.value = String(Math.round(audio.settings.sfx * 100));
    mute.checked = audio.settings.muted;
    effects.checked = graphics.effects;
    const ready = pwa.installed
      ? 'Installed as an app.'
      : pwa.offlineReady
        ? 'Ready to play offline: single-player games now start without internet.'
        : 'Getting ready to play offline…';
    offline.textContent = `${ready} Multiplayer needs an internet connection.`;
    install.classList.toggle('hidden', !pwa.canInstall);
  };

  music.addEventListener('input', () => audio.update({ music: Number(music.value) / 100, muted: false }));
  sfx.addEventListener('input', () => audio.update({ sfx: Number(sfx.value) / 100, muted: false }));
  // Mutând un slider, sunetul pornește din nou: căsuța „Mute” se debifează singură.
  for (const s of [music, sfx]) s.addEventListener('input', () => (mute.checked = false));
  mute.addEventListener('change', () => {
    audio.update({ muted: mute.checked });
    opts.onMute(mute.checked);
  });
  effects.addEventListener('change', () => {
    graphics.effects = effects.checked;
    saveGraphics(graphics);
    opts.onGraphics(graphics);
  });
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
