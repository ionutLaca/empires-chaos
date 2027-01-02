import { UNIT_KINDS } from './game/civs';
import { Simulation, type PlayerState, type StatsSample } from './game/sim';

// Ecranul de statistici: un tabel cu rezumatul fiecărui jucător și un grafic cu evoluția meciului în timp.
// Se construiește din `sim.players[].stats` și `sim.history`; nu modifică simularea.

type Metric = keyof StatsSample['players'][number];

const METRICS: { id: Metric; name: string; unit: string }[] = [
  { id: 'army', name: 'Army size', unit: 'units on the map' },
  { id: 'kills', name: 'Kills', unit: 'enemy units killed' },
  { id: 'goldEarned', name: 'Gold earned', unit: 'total gold' },
  { id: 'defenses', name: 'Defenses', unit: '% of castle, tower and barracks health left' },
];

/** Un rând din tabel: valoarea pentru fiecare jucător și cum o afișăm. */
interface Row {
  label: string;
  hint?: string;
  value: (p: PlayerState) => number;
  format?: (v: number, p: PlayerState) => string;
  /** Ce valoare e „cea mai bună” (evidențiată): mare, mică sau niciuna. */
  best?: 'high' | 'low';
  /** Text la trecerea mouse-ului peste o celulă. */
  title?: (p: PlayerState) => string;
}

const fmtNum = (v: number) => Math.round(v).toLocaleString('en-US');

export function fmtTime(sec: number): string {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ordinal(n: number): string {
  return `${n}${['th', 'st', 'nd', 'rd'][n] ?? 'th'}`;
}

const trained = (p: PlayerState) => UNIT_KINDS.reduce((sum, k) => sum + p.stats.unitsTrained[k], 0);
const spent = (p: PlayerState) => p.stats.goldOnUpgrades + p.stats.goldOnHeroes;
/** Nivelurile cumpărate la castel și la toate barăcile. */
const upgrades = (p: PlayerState) => [p.levels, ...p.barracks.map((b) => b.levels)].flatMap((l) => Object.values(l)).reduce((sum, l) => sum + l, 0);

function rowGroups(sim: Simulation, ended: boolean): { title: string; rows: Row[] }[] {
  // Cât a supraviețuit fiecare; cine e încă în joc are timpul de acum.
  const survived = (p: PlayerState) => p.eliminatedAt ?? sim.time;
  return [
    {
      title: 'Result',
      rows: [
        {
          label: 'Place',
          value: (p) => p.place ?? 0,
          format: (v) => (v ? ordinal(v) : ended ? 'Unfinished' : 'Still fighting'),
        },
        { label: 'Survived', value: survived, format: (v) => fmtTime(v), best: 'high' },
      ],
    },
    {
      title: 'Army',
      rows: [
        {
          label: 'Units trained',
          value: trained,
          best: 'high',
          title: (p) => UNIT_KINDS.filter((k) => p.stats.unitsTrained[k] > 0).map((k) => `${p.civ.units[k].name}: ${p.stats.unitsTrained[k]}`).join('\n'),
        },
        { label: 'Units lost', value: (p) => p.unitsLost, best: 'low' },
        { label: 'Kills', value: (p) => p.kills, best: 'high' },
        {
          label: 'Kill / loss ratio',
          value: (p) => p.kills / Math.max(1, p.unitsLost),
          format: (v) => v.toFixed(2),
          best: 'high',
        },
        { label: 'Extra waves called', hint: 'Reinforcements ability', value: (p) => p.reinforcements, best: 'high' },
        { label: 'Largest army', hint: 'Most units on the map at once', value: (p) => p.stats.peakArmy, best: 'high' },
      ],
    },
    {
      title: 'Combat',
      rows: [
        { label: 'Damage to units', value: (p) => p.stats.damageToUnits, best: 'high' },
        { label: 'Damage to buildings', value: (p) => p.stats.damageToBuildings, best: 'high' },
        { label: 'Health restored', hint: 'By priests and hero abilities', value: (p) => p.stats.healing, best: 'high' },
        { label: 'Towers destroyed', value: (p) => p.stats.towersDestroyed, best: 'high' },
        { label: 'Barracks destroyed', value: (p) => p.stats.barracksDestroyed, best: 'high' },
        { label: 'Castles destroyed', value: (p) => p.stats.castlesDestroyed, best: 'high' },
      ],
    },
    {
      title: 'Economy',
      rows: [
        { label: 'Gold earned', hint: 'Income, bounties and plunder, without the War Chest', value: (p) => p.stats.goldEarned, best: 'high' },
        { label: 'Spent on upgrades', hint: 'Rebuilt barracks included', value: (p) => p.stats.goldOnUpgrades },
        { label: 'Spent on heroes', value: (p) => p.stats.goldOnHeroes, title: (p) => p.civ.heroes.map((h, i) => `${h.short} summoned ${p.heroes[i].bought} time${p.heroes[i].bought === 1 ? '' : 's'}`).join(', ') },
        {
          label: 'Gold left unspent',
          value: (p) => p.gold,
          title: (p) => `${fmtNum(spent(p))} g spent in total`,
        },
        {
          label: 'Upgrades bought',
          value: upgrades,
          best: 'high',
          // Tier-ul celei mai bune barăci (fiecare îl are pe al ei).
          format: (v, p) => `${v} · Tier ${Math.max(...p.barracks.map((b) => b.levels.tier)) + 1}`,
        },
      ],
    },
  ];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function summaryTable(sim: Simulation, tags: (slot: number) => string, ended: boolean): string {
  const players = sim.players;
  const head = players
    .map((p) => {
      const tag = tags(p.slot);
      return `<th style="--civ:${p.css}"><span class="swatch"></span>${p.name}${tag ? ` <small>(${esc(tag)})</small>` : ''}</th>`;
    })
    .join('');
  const body = rowGroups(sim, ended)
    .map((g) => {
      const rows = g.rows
        .map((r) => {
          const values = players.map(r.value);
          const bestValue = r.best === 'high' ? Math.max(...values) : r.best === 'low' ? Math.min(...values) : null;
          // Evidențiem doar dacă cineva iese în evidență (nu când toți au aceeași valoare).
          const highlight = bestValue !== null && values.some((v) => v !== bestValue);
          const cells = players
            .map((p, i) => {
              const v = values[i];
              const text = r.format ? r.format(v, p) : fmtNum(v);
              const title = r.title?.(p);
              const cls = highlight && v === bestValue ? ' class="best"' : '';
              return `<td${cls}${title ? ` title="${esc(title)}"` : ''}>${text}</td>`;
            })
            .join('');
          const label = r.hint ? `<span title="${esc(r.hint)}">${r.label}</span>` : r.label;
          return `<tr><th scope="row">${label}</th>${cells}</tr>`;
        })
        .join('');
      return `<tbody><tr class="group"><th colspan="${players.length + 1}">${g.title}</th></tr>${rows}</tbody>`;
    })
    .join('');
  return `<div class="stats-table-wrap"><table class="stats-table"><thead><tr><th></th>${head}</tr></thead>${body}</table></div>`;
}

// ------------------------------------------------------------------ grafic

const W = 640;
const H = 260;
const PAD = { left: 44, right: 92, top: 12, bottom: 26 };

/** Pași „rotunzi” pentru axa verticală (1, 2, 5 × 10^n). */
function niceStep(max: number, ticks = 4): number {
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

function chartSvg(sim: Simulation, samples: StatsSample[], metric: Metric): string {
  const players = sim.players;
  const maxT = Math.max(samples[samples.length - 1].time, 1);
  const maxV = metric === 'defenses' ? 100 : Math.max(1, ...samples.flatMap((s) => s.players.map((p) => p[metric])));
  const step = niceStep(maxV);
  const top = Math.ceil(maxV / step) * step;
  const x = (t: number) => PAD.left + (t / maxT) * (W - PAD.left - PAD.right);
  const y = (v: number) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom);

  let grid = '';
  for (let v = 0; v <= top + 1e-9; v += step) {
    grid += `<line class="grid" x1="${PAD.left}" x2="${W - PAD.right}" y1="${y(v)}" y2="${y(v)}"/>`;
    grid += `<text class="tick" x="${PAD.left - 6}" y="${y(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`;
  }
  const tStep = niceStep(maxT / 60, 5) * 60;
  for (let t = 0; t <= maxT + 1e-9; t += tStep) {
    grid += `<text class="tick" x="${x(t)}" y="${H - 6}" text-anchor="middle">${fmtTime(t)}</text>`;
  }

  // Un jucător eliminat are linia doar până la momentul eliminării.
  const visible = (slot: number, s: StatsSample) => {
    const at = players[slot].eliminatedAt;
    return at === null || s.time <= at + 0.001 || metric === 'kills' || metric === 'goldEarned';
  };

  const lines = players
    .map((p) => {
      const pts = samples.filter((s) => visible(p.slot, s)).map((s) => `${x(s.time).toFixed(1)},${y(s.players[p.slot][metric]).toFixed(1)}`);
      return `<polyline class="series" style="--civ:${p.css}" points="${pts.join(' ')}"/>`;
    })
    .join('');

  // Etichete la capătul fiecărei linii, împinse în jos ca să nu se suprapună.
  const ends = players
    .map((p) => {
      const last = samples.filter((s) => visible(p.slot, s)).pop()!;
      const ly = y(last.players[p.slot][metric]);
      return { p, x: x(last.time), dotY: ly, y: ly };
    })
    .sort((a, b) => a.y - b.y);
  const GAP = 14;
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + GAP);
  // Dacă au ieșit sub grafic (de ex. mai mulți jucători la zero), le urcăm înapoi.
  const bottom = H - PAD.bottom;
  if (ends.length) ends[ends.length - 1].y = Math.min(ends[ends.length - 1].y, bottom);
  for (let i = ends.length - 2; i >= 0; i--) ends[i].y = Math.min(ends[i].y, ends[i + 1].y - GAP);
  const labels = ends
    .map(
      (e) =>
        `<circle class="end" style="--civ:${e.p.css}" cx="${e.x}" cy="${e.dotY}" r="4"/>` +
        `<rect class="end-swatch" style="--civ:${e.p.css}" x="${W - PAD.right + 8}" y="${e.y - 4}" width="8" height="8" rx="2"/>` +
        `<text class="end-label" x="${W - PAD.right + 20}" y="${e.y + 4}">${e.p.name}</text>`,
    )
    .join('');

  return `<svg viewBox="0 0 ${W} ${H}" class="stats-chart" role="img" aria-label="${METRICS.find((m) => m.id === metric)!.name} over time">
    ${grid}${lines}${labels}
    <line class="cursor hidden" y1="${PAD.top}" y2="${H - PAD.bottom}"/>
    <rect class="hit" x="${PAD.left}" y="${PAD.top}" width="${W - PAD.left - PAD.right}" height="${H - PAD.top - PAD.bottom}"/>
  </svg>`;
}

/** Afișează graficul pentru o măsură și leagă tooltip-ul de la trecerea mouse-ului. */
function drawChart(root: HTMLElement, sim: Simulation, samples: StatsSample[], metric: Metric): void {
  const box = root.querySelector<HTMLElement>('.chart-box')!;
  box.innerHTML = chartSvg(sim, samples, metric) + '<div class="chart-tip hidden"></div>';
  root.querySelector('.chart-unit')!.textContent = METRICS.find((m) => m.id === metric)!.unit;
  const svg = box.querySelector('svg')!;
  const cursor = svg.querySelector<SVGLineElement>('.cursor')!;
  const tip = box.querySelector<HTMLElement>('.chart-tip')!;
  const maxT = Math.max(samples[samples.length - 1].time, 1);

  const move = (ev: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * W;
    const t = ((sx - PAD.left) / (W - PAD.left - PAD.right)) * maxT;
    let s = samples[0];
    for (const c of samples) if (Math.abs(c.time - t) < Math.abs(s.time - t)) s = c;
    const cx = PAD.left + (s.time / maxT) * (W - PAD.left - PAD.right);
    cursor.setAttribute('x1', String(cx));
    cursor.setAttribute('x2', String(cx));
    cursor.classList.remove('hidden');
    const rows = sim.players
      .map((p) => ({ p, v: s.players[p.slot][metric] }))
      .sort((a, b) => b.v - a.v)
      .map(
        ({ p, v }) =>
          `<div style="--civ:${p.css}"><span class="swatch"></span>${p.name}<b>${metric === 'defenses' ? Math.round(v) + '%' : fmtNum(v)}</b></div>`,
      )
      .join('');
    tip.innerHTML = `<div class="tip-time">${fmtTime(s.time)}</div>${rows}`;
    tip.classList.remove('hidden');
    const px = (cx / W) * r.width;
    tip.style.left = `${px > r.width / 2 ? px - tip.offsetWidth - 12 : px + 12}px`;
  };
  const leave = () => {
    cursor.classList.add('hidden');
    tip.classList.add('hidden');
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', leave);
}

/**
 * Construiește panoul de statistici (rezumat + grafic) în elementul dat.
 * `tags` dă textul scris lângă numele civilizației (de ex. „You” sau numele jucătorului în multiplayer).
 */
export function renderStats(root: HTMLElement, sim: Simulation, tags: (slot: number) => string = () => '', ended = false): void {
  // În timpul meciului adăugăm și starea de acum, ca graficul să ajungă până în prezent.
  const samples = sim.isOver ? [...sim.history] : [...sim.history, sim.snapshot()];
  root.innerHTML = `
    <div class="stats-tabs" role="tablist">
      <button class="active" data-tab="summary">Summary</button>
      <button data-tab="chart">Over time</button>
    </div>
    <div class="stats-pane" data-pane="summary">${summaryTable(sim, tags, ended)}</div>
    <div class="stats-pane hidden" data-pane="chart">
      <div class="metric-buttons">${METRICS.map((m, i) => `<button data-metric="${m.id}"${i === 0 ? ' class="active"' : ''}>${m.name}</button>`).join('')}</div>
      <div class="chart-unit"></div>
      <div class="chart-box"></div>
    </div>`;

  root.querySelectorAll<HTMLButtonElement>('.stats-tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      root.querySelectorAll('.stats-tabs button').forEach((o) => o.classList.toggle('active', o === b));
      root.querySelectorAll<HTMLElement>('.stats-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.tab));
    }),
  );
  root.querySelectorAll<HTMLButtonElement>('.metric-buttons button').forEach((b) =>
    b.addEventListener('click', () => {
      root.querySelectorAll('.metric-buttons button').forEach((o) => o.classList.toggle('active', o === b));
      drawChart(root, sim, samples, b.dataset.metric as Metric);
    }),
  );
  drawChart(root, sim, samples, 'army');
}
