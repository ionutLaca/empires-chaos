// Rulează multe meciuri fără grafică și arată cât de des câștigă fiecare civilizație.
// Folosire: npx tsx tests/balance.ts [meciuri, implicit 40]
// Meciurile se împart pe nucleele procesorului (câte un worker pe nucleu). Fiecare meci își are sămânța lui și nu
// depinde de celelalte, deci rezultatul e același oricâte nuclee ar avea calculatorul; doar durează mai puțin.
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { PERSONALITIES } from '../src/game/ai';
import { PLAYABLE_CIVS, type CivId } from '../src/game/civs';
import { SIM_DT } from '../src/game/config';
import { Rng } from '../src/game/rng';
import { Simulation } from '../src/game/sim';

/** Ce iese dintr-un meci: civilizația câștigătoare (null dacă nu s-a terminat în 40 de minute) și durata. */
interface GameResult {
  winner: string | null;
  time: number;
}

interface Job {
  first: number;
  step: number;
  games: number;
}

function playGame(g: number): GameResult {
  const ids = PLAYABLE_CIVS.map((c) => c.id);
  const civs = new Rng(500000 + g * 7919).shuffle(ids) as CivId[];
  // Stilul calculatorului contează mai mult decât civilizația (câștigă aproape mereu cel agresiv sau cel echilibrat),
  // deci la fiecare 4 meciuri fiecare civilizație joacă o dată fiecare stil. Împărțite la întâmplare, civilizația care
  // nimerește mai des stilul agresiv ar părea mai puternică decât e.
  const turns = new Rng(900000 + Math.floor(g / 4) * 6101).shuffle(ids);
  const personalities = civs.map((c) => PERSONALITIES[(turns.indexOf(c) + g) % PERSONALITIES.length]);
  const sim = new Simulation({ civs, humanSlot: -1, seed: 1000 + g, personalities });
  for (let i = 0; i < (40 * 60) / SIM_DT && !sim.isOver; i++) sim.step(SIM_DT);
  return { winner: sim.isOver ? sim.players[sim.winner!].civ.name : null, time: sim.time };
}

/** Meciurile first, first + step, first + 2·step, … (fiecare worker ia altele). */
function playJob({ first, step, games }: Job): GameResult[] {
  const results: GameResult[] = [];
  for (let g = first; g < games; g += step) results.push(playGame(g));
  return results;
}

function runWorker(job: Job): Promise<GameResult[]> {
  return new Promise((resolve, reject) => {
    // Worker-ul pornește același fișier, cu aceleași opțiuni de Node (inclusiv încărcătorul tsx pentru TypeScript).
    const worker = new Worker(new URL(import.meta.url), { workerData: job });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`Worker-ul pentru meciurile de la ${job.first} s-a oprit cu codul ${code}`));
    });
  });
}

if (isMainThread) {
  const GAMES = Number(process.argv[2] ?? 40);
  if (!Number.isInteger(GAMES) || GAMES < 1) {
    // Altfel 1.5 ar juca un singur meci dar ar scrie „Meciuri: 1.5”, iar un text ar da „Meciuri: NaN”.
    console.error(`Numărul de meciuri trebuie să fie un întreg pozitiv, nu „${process.argv[2]}”.`);
    process.exit(1);
  }
  const threads = Math.max(1, Math.min(GAMES, availableParallelism()));
  const results = (
    await Promise.all(Array.from({ length: threads }, (_, k) => runWorker({ first: k, step: threads, games: GAMES })))
  ).flat();

  const wins: Record<string, number> = {};
  const durations: number[] = [];
  let unfinished = 0;
  for (const r of results) {
    if (r.winner === null) {
      unfinished++;
      continue;
    }
    wins[r.winner] = (wins[r.winner] ?? 0) + 1;
    durations.push(r.time);
  }

  durations.sort((a, b) => a - b);
  const min = (s: number) => `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}s`;
  console.log(`Meciuri: ${GAMES}, neterminate în 40 min: ${unfinished}`);
  console.log('Victorii:', Object.fromEntries(Object.entries(wins).sort(([a], [b]) => a.localeCompare(b))));
  if (durations.length) console.log(`Durată: min ${min(durations[0])}, mediană ${min(durations[Math.floor(durations.length / 2)])}, max ${min(durations[durations.length - 1])}`);
} else {
  parentPort!.postMessage(playJob(workerData as Job));
}
