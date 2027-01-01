import { PACE, SIM_DT } from './game/config';
import type { SimEvent, Simulation } from './game/sim';

/**
 * Ce au în comun un meci local (MatchController) și unul de multiplayer (NetMatch, în src/net):
 * grafica și HUD-ul lucrează doar cu asta.
 */
export interface MatchLike {
  readonly sim: Simulation;
  /** Poziția jucătorului din acest browser; -1 în modul spectator. */
  readonly localSlot: number;
  /**
   * Momentul de joc care se desenează acum. Simularea merge în pași de 1/30 s, dar ecranele arată 60-120 de cadre pe
   * secundă: grafica așază unitățile între ultimii doi pași, ca mișcarea să fie lină.
   */
  readonly viewTime: number;
  paused: boolean;
  speed: number;
  /** Apelat la fiecare cadru, cu timpul real (ms). */
  advance(now?: number): void;
  takeEvents(): SimEvent[];
}

/** Leagă timpul real de simulare: ritmul jocului (PACE), pauză, viteză (1x/2x/4x) și pași ficși. */
export class MatchController implements MatchLike {
  paused = false;
  speed = 1;
  private acc = 0;
  private lastNow: number | null = null;

  constructor(
    readonly sim: Simulation,
    readonly localSlot: number,
  ) {}

  /** Cu cel mult un pas în urma simulării. */
  get viewTime(): number {
    return this.sim.time - SIM_DT + Math.min(this.acc, SIM_DT);
  }

  takeEvents(): SimEvent[] {
    return this.sim.takeEvents();
  }

  /**
   * Avansează simularea cu timpul real scurs de la apelul anterior.
   * Măsurăm noi timpul real între cadre (nu ne bazăm pe ce raportează biblioteca grafică),
   * ca la FPS mic jocul să nu meargă mai încet decât ceasul real.
   */
  advance(now = performance.now()): void {
    const deltaMs = this.lastNow === null ? 0 : now - this.lastNow;
    this.lastNow = now;
    if (this.paused || this.sim.isOver) return;
    // Limităm delta ca un tab trecut în fundal să nu producă un salt uriaș.
    this.acc += (Math.min(deltaMs, 250) / 1000) * PACE * this.speed;
    let steps = 0;
    while (this.acc >= SIM_DT && steps < 40) {
      this.sim.step(SIM_DT);
      this.acc -= SIM_DT;
      steps++;
    }
  }
}
