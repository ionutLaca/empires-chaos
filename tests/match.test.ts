// Ritmul meciului: cât timp de joc trece în browser într-o secundă adevărată (pentru server, vezi multiplayer.test.ts).
import { describe, expect, it } from 'vitest';
import { PACE, SIM_DT } from '../src/game/config';
import { Simulation } from '../src/game/sim';
import { MatchController } from '../src/match';

/** Un meci desenat la 60 de cadre pe secundă, timp de `seconds` secunde adevărate; întoarce cât timp de joc a trecut. */
function play(seconds: number, setup: (m: MatchController) => void = () => {}): number {
  const match = new MatchController(new Simulation({ civs: ['romani', 'daci', 'egipteni', 'vikingi'], humanSlot: 0, seed: 1 }), 0);
  setup(match);
  for (let frame = 0; frame <= seconds * 60; frame++) match.advance((frame * 1000) / 60);
  return match.sim.time;
}

describe('ritmul meciului', () => {
  it('la 1x jocul merge mai calm decât ceasul, iar butoanele de viteză îl înmulțesc', () => {
    expect(PACE).toBeLessThan(1);
    expect(Math.abs(play(10) - 10 * PACE)).toBeLessThan(2 * SIM_DT);
    expect(Math.abs(play(10, (m) => (m.speed = 2)) - 20 * PACE)).toBeLessThan(3 * SIM_DT);
    expect(play(3, (m) => (m.paused = true))).toBe(0);
  });
});
