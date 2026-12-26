import { registerSW } from 'virtual:pwa-register';

/**
 * Jocul ca aplicație instalabilă, care merge și fără internet (PWA).
 * La prima vizită, un service worker (generat de vite-plugin-pwa în vite.config.ts) păstrează în browser
 * toate fișierele jocului; după aceea, singleplayer-ul pornește și offline, iar paginile se încarcă din
 * telefon, nu de pe server (mai puțin trafic pe Render). Multiplayer-ul are nevoie de internet.
 */

/** Evenimentul prin care Chrome / Android oferă instalarea (nu e încă în tipurile standard ale DOM-ului). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface PwaState {
  /** Fișierele jocului sunt păstrate în browser: merge și fără internet. */
  offlineReady: boolean;
  /** Browserul permite instalarea acum (Chrome / Edge / Android). */
  canInstall: boolean;
  /** Rulează deja ca aplicație instalată (fără bara browserului). */
  installed: boolean;
}

export const pwa: PwaState = { offlineReady: false, canInstall: false, installed: false };
let installPrompt: InstallPromptEvent | null = null;
let reloadWaiting = false;
let listener: (() => void) | null = null;

/** Apelat când se schimbă ceva în `pwa` (ca ecranul Settings să se actualizeze). */
export function onPwaChange(fn: () => void): void {
  listener = fn;
}

/**
 * Pornește service worker-ul. `inMatch`: dacă e un meci în desfășurare, o versiune nouă a jocului nu reîncarcă
 * pagina în mijlocul lui; se aplică la întoarcerea în meniu (vezi applyPendingUpdate).
 */
export function initPwa(inMatch: () => boolean): void {
  pwa.installed = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
  if (!('serviceWorker' in navigator)) return;

  registerSW({
    immediate: true,
    onOfflineReady() {
      pwa.offlineReady = true;
      listener?.();
    },
    onRegisteredSW(_url, reg) {
      // Dacă service worker-ul era deja instalat de la o vizită anterioară, jocul e deja gata de offline.
      if (reg?.active) {
        pwa.offlineReady = true;
        listener?.();
      }
    },
    onNeedReload() {
      if (inMatch()) reloadWaiting = true;
      else window.location.reload();
    },
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e as InstallPromptEvent;
    pwa.canInstall = true;
    listener?.();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    pwa.canInstall = false;
    pwa.installed = true;
    listener?.();
  });
}

/** Arată fereastra de instalare a browserului. */
export async function installApp(): Promise<void> {
  if (!installPrompt) return;
  const p = installPrompt;
  installPrompt = null;
  pwa.canInstall = false;
  await p.prompt();
  await p.userChoice;
  listener?.();
}

/** A apărut o versiune nouă cât jucai: o încarcă acum (la întoarcerea în meniu). */
export function applyPendingUpdate(): void {
  if (reloadWaiting) window.location.reload();
}
