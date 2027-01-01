// Cât poate duce serverul. Fiecare meci pornit rulează pe server o simulare întreagă, de 18 ori pe secundă,
// și trimite starea lui de 9 ori pe secundă fiecărui jucător. Pe planul gratuit, Render dă serverului doar
// 0,15 dintr-un procesor (metrica „cpu_limit” din Render). Am măsurat un meci de 4 (simularea și stările trimise):
// ~0,01 procesoare în primele minute, ~0,03 spre final, cu 450–600 de unități pe hartă, și ~0,045 în bătăliile cele mai
// mari. Cu 30 de pași pe secundă, cum era înainte, același meci cerea cu 60% mai mult, iar pe Render, la meciurile
// jucate pe 16–17 decembrie 2026, metrica „cpu_usage” a arătat cel mult ~0,06 pe meci. Pe planul gratuit încap deci
// liniștit două meciuri deodată; limita a rămas cea de atunci până se vede și pe Render cât cere un meci acum.
//
// Ca meciurile care rulează să nu sufere, serverul nu mai pornește meciuri noi când:
// - sunt deja atâtea meciuri câte încap pe procesorul lui (limita `maxGames`), sau
// - măsoară că e încărcat: folosește mult din procesorul primit, ori bucla meciurilor începe să întârzie
//   (semn că sistemul îl oprește pentru că a depășit procesorul primit).
// Cine revine într-un meci început intră mereu: nu adaugă nimic de calculat.

import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

/** Cât procesor păstrăm pentru un meci de 4 (cât a cerut cel mult pe Render, cu o mică rezervă). */
export const GAME_CPU = 0.07;
/** Procesorul de pe planul gratuit Render, dacă rulăm pe Render și nu putem citi limita din sistem. */
const RENDER_FREE_CPU = 0.15;

function readNumbers(path: string): string[] | null {
  try {
    return readFileSync(path, 'utf8').trim().split(/\s+/);
  } catch {
    return null;
  }
}

/**
 * Câte procesoare are voie să folosească serverul. Întâi variabila CPU_LIMIT, apoi limita pusă de sistem
 * containerului (cgroup: „15000 100000” = 15 ms din fiecare 100 ms = 0,15 procesoare), altfel toate procesoarele.
 */
export function cpuLimit(): number {
  const env = Number(process.env.CPU_LIMIT);
  if (Number.isFinite(env) && env > 0) return env;
  const v2 = readNumbers('/sys/fs/cgroup/cpu.max');
  if (v2 && v2[0] !== 'max' && Number(v2[0]) > 0 && Number(v2[1]) > 0) return Number(v2[0]) / Number(v2[1]);
  const quota = Number(readNumbers('/sys/fs/cgroup/cpu/cpu.cfs_quota_us')?.[0]);
  const period = Number(readNumbers('/sys/fs/cgroup/cpu/cpu.cfs_period_us')?.[0]);
  if (quota > 0 && period > 0) return quota / period;
  return process.env.RENDER ? RENDER_FREE_CPU : availableParallelism();
}

/** Câte meciuri pot rula deodată pe `cpu` procesoare (cel puțin unul). */
export function gamesFor(cpu: number): number {
  return Math.max(1, Math.floor(cpu / GAME_CPU));
}

/**
 * Măsoară încărcarea serverului, cu medii pe ultimele ~10 secunde (o clipă grea nu blochează nimic):
 * - `cpu`: procesorul folosit, ca parte din cel primit (1 = tot);
 * - `lag`: cât din timp a întârziat bucla meciurilor (0 = mereu la timp).
 */
export class LoadMeter {
  cpu = 0;
  lag = 0;
  private lastCpu = process.cpuUsage();
  private lastAt = performance.now();
  private late = 0;

  constructor(
    /** Procesoarele primite (vezi cpuLimit). */
    readonly limit: number,
    /** De la ce parte din procesor serverul e „încărcat”. */
    readonly maxCpu = 0.75,
    /** De la ce parte din timp în întârziere serverul e „încărcat”. */
    readonly maxLag = 0.1,
    private readonly windowMs = 10_000,
  ) {}

  /** Apelat la fiecare trecere a buclei: au trecut `elapsed` ms, deși trebuiau să treacă `expected`. */
  tick(elapsed: number, expected: number): void {
    // Câteva milisecunde în plus sunt normale (cronometrele nu sunt exacte); peste atât e întârziere.
    this.late += Math.max(0, elapsed - expected - 10);
    const now = performance.now();
    const wall = now - this.lastAt;
    if (wall < 1000) return;
    const used = process.cpuUsage(this.lastCpu);
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    const k = 1 - Math.exp(-wall / this.windowMs);
    this.cpu += ((used.user + used.system) / 1000 / wall / this.limit - this.cpu) * k;
    this.lag += (Math.min(1, this.late / wall) - this.lag) * k;
    this.late = 0;
  }

  /** Serverul e prea încărcat ca să mai pornească un meci. */
  overloaded(): boolean {
    return this.cpu > this.maxCpu || this.lag > this.maxLag;
  }
}
