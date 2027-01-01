import { SIM_DT } from '../game/config';
import type { Simulation } from '../game/sim';

/**
 * Unde suntem între ultimii doi pași ai simulării. Simularea merge în pași de 1/30 s; ecranele arată 60-120 de cadre pe
 * secundă, așa că grafica desenează lucrurile între pasul dinainte și cel de acum.
 */
export class StepClock {
  /** Câți pași a făcut simularea de la cadrul trecut. */
  steps = 0;
  /** 0 = la pasul dinainte, 1 = la cel de acum. */
  alpha = 1;
  private time = -1;

  update(sim: Simulation, viewTime: number): void {
    this.steps = sim.time === this.time ? 0 : Math.max(1, Math.round((sim.time - this.time) / SIM_DT));
    this.time = sim.time;
    this.alpha = Math.max(0, Math.min(1, 1 - (sim.time - viewTime) / SIM_DT));
  }
}

/** Un lucru care se mișcă lin (`x`, `y`), deși simularea îl mută din pas în pas. */
export class Glide {
  x: number;
  y: number;

  /** `x`, `y`: unde e acum în simulare; `fromX`, `fromY`: unde era la pasul dinainte. */
  constructor(
    private toX: number,
    private toY: number,
    private fromX = toX,
    private fromY = toY,
  ) {
    this.x = fromX;
    this.y = fromY;
  }

  update(x: number, y: number, { steps, alpha }: StepClock): void {
    if (steps > 0) {
      // La viteză mare, simularea face mai mulți pași într-un cadru; ne interesează doar ultimul.
      const before = 1 - 1 / steps;
      this.fromX = this.toX + (x - this.toX) * before;
      this.fromY = this.toY + (y - this.toY) * before;
      this.toX = x;
      this.toY = y;
    }
    this.x = this.fromX + (this.toX - this.fromX) * alpha;
    this.y = this.fromY + (this.toY - this.fromY) * alpha;
  }
}
