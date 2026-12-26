/**
 * Iconițe „i” cu explicații. Pe desktop explicația apare cât timp mouse-ul e deasupra iconiței,
 * pe telefon la atingere; o atingere (sau un click) oriunde în afară o închide.
 *
 * Textul stă ascuns în iconiță (<span class="info-body">), ca să poată fi actualizat ca orice alt text din HUD;
 * un singur pop-up (#info-pop) îl arată lângă iconița deschisă.
 * Iconițele pot sta și în interiorul butoanelor: atingerea lor nu ajunge la buton.
 */

const pop = document.createElement('div');
pop.id = 'info-pop';
pop.setAttribute('role', 'tooltip');
pop.hidden = true;

/** Iconița a cărei explicație e afișată acum. */
let current: HTMLElement | null = null;
/** Deschisă prin atingere / click (rămâne până la o atingere în afară), nu doar prin hover. */
let pinned = false;
/** O atingere în afară închide explicația fără să apese și ce era sub deget (de exemplu un upgrade). */
let swallowClick = false;

/** Creează o iconiță „i” cu textul dat (HTML deja sigur). */
export function infoIcon(html = '', label = 'More info'): HTMLElement {
  const icon = document.createElement('span');
  icon.className = 'info';
  icon.innerHTML = `<span class="info-body"></span>`;
  icon.querySelector('.info-body')!.innerHTML = html;
  prepare(icon, label);
  return icon;
}

/** Elementul în care stă textul unei iconițe (de schimbat cu textContent / innerHTML). */
export function infoBody(icon: Element): HTMLElement {
  return icon.querySelector<HTMLElement>('.info-body')!;
}

function prepare(icon: HTMLElement, label = 'More info'): void {
  icon.tabIndex = 0;
  icon.setAttribute('role', 'button');
  if (!icon.hasAttribute('aria-label')) icon.setAttribute('aria-label', label);
}

function show(icon: HTMLElement, pin: boolean): void {
  current = icon;
  pinned = pin;
  icon.classList.add('open');
  icon.setAttribute('aria-expanded', 'true');
  pop.innerHTML = infoBody(icon).innerHTML;
  pop.hidden = false;
  place();
}

function hide(): void {
  if (current) {
    current.classList.remove('open');
    current.setAttribute('aria-expanded', 'false');
  }
  current = null;
  pinned = false;
  pop.hidden = true;
}

/** Pop-up-ul sub iconiță (sau deasupra, dacă jos nu are loc), mereu în interiorul ecranului. */
function place(): void {
  if (!current) return;
  const r = current.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return hide(); // iconița a dispărut (ecran schimbat)
  const margin = 8;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  pop.style.maxWidth = `${Math.min(300, vw - 2 * margin)}px`;
  // Măsurat de la marginea din stânga: lângă cea din dreapta s-ar îngusta, iar textul ar ieși mai înalt decât e.
  pop.style.left = '0';
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const left = Math.max(margin, Math.min(r.left + r.width / 2 - w / 2, vw - w - margin));
  let top = r.bottom + 6;
  if (top + h > vh - margin && r.top - 6 - h >= margin) top = r.top - 6 - h;
  pop.style.left = `${left}px`;
  pop.style.top = `${Math.max(margin, Math.min(top, vh - h - margin))}px`;
}

/** Dacă explicația deschisă s-a schimbat între timp (de exemplu după un upgrade), o actualizăm. */
export function refreshInfoTip(): void {
  if (!current) return;
  if (!current.isConnected || current.offsetParent === null) return hide();
  const html = infoBody(current).innerHTML;
  if (pop.innerHTML !== html) {
    pop.innerHTML = html;
    place();
  }
}

const iconOf = (t: EventTarget | null): HTMLElement | null =>
  t instanceof Element ? t.closest<HTMLElement>('.info') : null;

export function initInfoTips(): void {
  document.body.appendChild(pop);
  document.querySelectorAll<HTMLElement>('.info').forEach((icon) => prepare(icon));

  // Hover (doar mouse; pe ecranele tactile „hover-ul” simulat l-ar deschide și închide imediat).
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const icon = iconOf(e.target);
    if (icon && icon !== current && !pinned) show(icon, false);
  });
  document.addEventListener('pointerout', (e) => {
    if (e.pointerType !== 'mouse' || pinned || !current) return;
    if (iconOf(e.target) === current && iconOf(e.relatedTarget) !== current) hide();
  });

  // O atingere în afara iconiței și a explicației o închide.
  document.addEventListener(
    'pointerdown',
    (e) => {
      swallowClick = false;
      if (!current || iconOf(e.target) === current || pop.contains(e.target as Node)) return;
      const wasPinned = pinned;
      hide();
      if (wasPinned && e.pointerType !== 'mouse') swallowClick = true;
    },
    true,
  );

  // Atingerea / click-ul pe iconiță deschide sau închide explicația și nu apasă butonul în care stă iconița.
  document.addEventListener(
    'click',
    (e) => {
      const icon = iconOf(e.target);
      if (icon || swallowClick) {
        e.preventDefault();
        e.stopPropagation();
      }
      swallowClick = false;
      if (!icon) return;
      if (icon === current && pinned) hide();
      else show(icon, true);
    },
    true,
  );

  // Tastatura: Enter / Space pe iconiță, Escape închide.
  document.addEventListener(
    'keydown',
    (e) => {
      swallowClick = false;
      if (e.key === 'Escape' && current) {
        hide();
        e.stopPropagation();
        return;
      }
      const icon = iconOf(e.target);
      if (!icon || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      e.stopPropagation();
      if (icon === current && pinned) hide();
      else show(icon, true);
    },
    true,
  );
  document.addEventListener('focusout', (e) => {
    if (iconOf(e.target) === current && !pinned) hide();
  });

  window.addEventListener('resize', place);
  document.addEventListener('scroll', place, true);
}
