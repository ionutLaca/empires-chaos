// Ajutoare pentru interfață. HUD-ul se actualizează de câteva ori pe secundă, deci atingem DOM-ul doar când se schimbă ceva.

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * Deschide sau închide o fereastră peste pagină („How to play”, Settings). Cât e deschisă, ce e în spate (în multiplayer
 * pot fi și formațiile sau ecranul de final) nu primește nici apăsări, nici Tab. Focusul stă pe fereastră, nu pe butonul
 * de la capătul ei: browserul derulează până la ce are focusul, deci pe un ecran mic textul s-ar deschide de la sfârșit.
 * Tot așa, Escape merge și după un click pe text.
 */
export function showWindow(modal: HTMLElement, open: boolean): void {
  modal.classList.toggle('hidden', !open);
  for (const screen of document.querySelectorAll<HTMLElement>('.screen, #overlay, #formation-modal')) screen.inert = open;
  if (!open) return;
  const box = modal.querySelector<HTMLElement>('.overlay-box')!;
  box.focus({ preventScroll: true });
  box.scrollTop = 0;
}

/** Schimbă textul doar dacă e diferit. */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/**
 * Butoanele din panou nu primesc `disabled`: un buton dezactivat nu mai primește nici hover, nici atingeri,
 * deci nici iconița „i” din el n-ar mai merge. Le marcăm doar ca inactive.
 */
export function setOff(b: HTMLElement, off: boolean): void {
  if (isOff(b) === off) return;
  b.classList.toggle('off', off);
  b.setAttribute('aria-disabled', String(off));
}

export function isOff(b: HTMLElement): boolean {
  return b.classList.contains('off');
}
