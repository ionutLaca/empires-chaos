// Ajutoare pentru interfață. HUD-ul se actualizează de câteva ori pe secundă, deci atingem DOM-ul doar când se schimbă ceva.

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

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
