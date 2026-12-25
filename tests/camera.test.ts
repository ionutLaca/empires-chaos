// Vederea de la începutul meciului (fără browser): în multiplayer, fiecare jucător își vede castelul în prim plan.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASE } from '../src/game/config';
import { CASTLE_POS, CENTER, LANE_NAMES, baseGates, lanesLeftToRight, type Vec } from '../src/game/map';
import { RtsCamera, castleView, type CameraView } from '../src/render3d/camera';
import { wx, wz } from '../src/render3d/coords';

const SLOTS = [0, 1, 2, 3];
/** Lățime / înălțime pentru hartă: pe laptop și pe tabletă panoul stă în dreapta; pe telefon harta e pătrată. */
const SCREENS = { laptop: 1076 / 768, telefon: 1, 'tabletă în picioare': 530 / 1180 };

let dom: EventTarget;
beforeEach(() => {
  dom = new EventTarget();
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

/** Camera adevărată din joc; în loc de pagină primește două obiecte care știu doar să trimită evenimente. */
function startCamera(home?: CameraView, aspect = SCREENS.laptop): RtsCamera {
  const rts = new RtsCamera(dom as HTMLElement, home);
  rts.setAspect(aspect);
  return rts;
}

/** Unde se vede un punct de pe sol: x de la -1 (stânga) la 1 (dreapta), y de la -1 (jos) la 1 (sus). */
function onScreen(rts: RtsCamera, p: Vec): THREE.Vector3 {
  rts.camera.updateMatrixWorld();
  return new THREE.Vector3(wx(p.x), 0, wz(p.y)).project(rts.camera);
}

const distanceTo = (rts: RtsCamera, p: Vec) => rts.camera.position.distanceTo(new THREE.Vector3(wx(p.x), 0, wz(p.y)));
const key = (type: 'keydown' | 'keyup', code: string) => window.dispatchEvent(Object.assign(new Event(type), { code }));

describe('camera la începutul meciului', () => {
  describe.each(Object.entries(SCREENS))('în multiplayer, pe %s', (_screen, aspect) => {
    it.each(SLOTS)('jucătorul de pe poziția %i își vede castelul jos, pe mijloc, cel mai aproape', (slot) => {
      const rts = startCamera(castleView(slot), aspect);
      const mine = onScreen(rts, CASTLE_POS[slot]);
      expect(mine.x).toBeCloseTo(0);
      expect(mine.y).toBeLessThan(-0.2);
      for (const other of SLOTS.filter((s) => s !== slot))
        expect(distanceTo(rts, CASTLE_POS[slot])).toBeLessThan(distanceTo(rts, CASTLE_POS[other]) / 1.5);
    });

    it.each(SLOTS)('de pe poziția %i încap pe ecran zidul, turnurile, terenul din spate (cu monumentul) și piața', (slot) => {
      const rts = startCamera(castleView(slot), aspect);
      const c = CASTLE_POS[slot];
      const around = (r: number, a: number): Vec => ({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
      const wall = SLOTS.map((k) => around(BASE.wallRadius, (k * Math.PI) / 2));
      const behind = around(BASE.groundRadius, Math.atan2(c.y - CENTER.y, c.x - CENTER.x));
      for (const p of [...wall, behind, ...baseGates(slot).flatMap((g) => g.towers), CENTER]) {
        const at = onScreen(rts, p);
        expect(Math.abs(at.x)).toBeLessThan(1);
        expect(Math.abs(at.y)).toBeLessThan(1);
      }
    });
  });

  it.each(SLOTS)('de pe poziția %i, culoarele Left / Middle / Right sunt pe ecran unde spune numele', (slot) => {
    const rts = startCamera(castleView(slot));
    const x = Object.fromEntries(lanesLeftToRight(slot).map((target, i) => [LANE_NAMES[i], onScreen(rts, CASTLE_POS[target]).x]));
    expect(x.Left).toBeLessThan(-0.5);
    expect(x.Middle).toBeCloseTo(0);
    expect(x.Right).toBeGreaterThan(0.5);
  });

  it('H readuce camera la castelul tău, oriunde ai fi mutat-o', () => {
    const rts = startCamera(castleView(1));
    const position = rts.camera.position.clone();
    const direction = rts.camera.quaternion.clone();

    key('keydown', 'KeyW');
    key('keydown', 'KeyQ');
    dom.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 400 }));
    rts.update(0.5);
    key('keyup', 'KeyW');
    key('keyup', 'KeyQ');
    expect(rts.camera.position.distanceTo(position)).toBeGreaterThan(300);

    key('keydown', 'KeyH');
    rts.update(0);
    expect(rts.camera.position.distanceTo(position)).toBeCloseTo(0);
    expect(rts.camera.quaternion.angleTo(direction)).toBeCloseTo(0);
  });

  it('în singleplayer rămâne toată harta, cu castelul tău (sudul) jos', () => {
    const rts = startCamera();
    const [north, east, south, west] = CASTLE_POS.map((p) => onScreen(rts, p));
    for (const at of [north, east, south, west]) {
      expect(Math.abs(at.x)).toBeLessThan(1);
      expect(Math.abs(at.y)).toBeLessThan(1);
    }
    expect(south.y).toBeLessThan(-0.5);
    expect(north.y).toBeGreaterThan(0.5);
    expect(west.x).toBeLessThan(-0.5);
    expect(east.x).toBeGreaterThan(0.5);
  });
});
