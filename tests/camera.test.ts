// Camera la începutul meciului (fără browser): în multiplayer, fiecare jucător își vede castelul în prim plan, după ce
// camera coboară de la toată harta. Și clădirile care se aleg apăsându-le pe hartă.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FortressBuilding } from '../src/fortress';
import { BASE, CASTLE } from '../src/game/config';
import { CASTLE_POS, CENTER, LANE_NAMES, baseGates, lanesLeftToRight, type Vec } from '../src/game/map';
import { Simulation } from '../src/game/sim';
import { BuildingPicker } from '../src/render3d/buildingPicker';
import { RtsCamera, castleView, type CameraView } from '../src/render3d/camera';
import { wx, wz } from '../src/render3d/coords';

const SLOTS = [0, 1, 2, 3];
/** Lățime / înălțime pentru hartă: pe laptop și pe tabletă panoul stă în dreapta; pe telefon harta e pătrată. */
const SCREENS = { laptop: 1076 / 768, telefon: 1, 'jumătate de ecran': 670 / 950, 'tabletă în picioare': 530 / 1180 };

let dom: EventTarget;
beforeEach(() => {
  dom = new EventTarget();
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

/** Camera adevărată din joc; în loc de pagină primește două obiecte care știu doar să trimită evenimente. */
function startCamera(home?: CameraView, aspect = SCREENS.laptop, intro = false): RtsCamera {
  const rts = new RtsCamera(dom as HTMLElement, home, intro);
  rts.setAspect(aspect);
  rts.update(0);
  return rts;
}

/** Unde se vede un punct de pe sol: x de la -1 (stânga) la 1 (dreapta), y de la -1 (jos) la 1 (sus). */
function onScreen(rts: RtsCamera, p: Vec): THREE.Vector3 {
  rts.camera.updateMatrixWorld();
  return new THREE.Vector3(wx(p.x), 0, wz(p.y)).project(rts.camera);
}

const distanceTo = (rts: RtsCamera, p: Vec) => rts.camera.position.distanceTo(new THREE.Vector3(wx(p.x), 0, wz(p.y)));
const key = (type: 'keydown' | 'keyup', code: string) => window.dispatchEvent(Object.assign(new Event(type), { code }));
const pointer = (type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number, on: EventTarget = window) =>
  on.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, clientX: x, clientY: y }));

/** Lasă camerele să meargă `seconds` secunde, câte 60 de cadre pe secundă. */
function run(seconds: number, ...cameras: RtsCamera[]): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) for (const rts of cameras) rts.update(1 / 60);
}

function expectSameView(a: RtsCamera, b: RtsCamera): void {
  expect(a.camera.position.distanceTo(b.camera.position)).toBeCloseTo(0);
  expect(a.camera.quaternion.angleTo(b.camera.quaternion)).toBeCloseTo(0);
}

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

    it.each(SLOTS)('de pe poziția %i încap pe ecran castelul, turnurile, terenul din spate (cu zidul și monumentul) și piața', (slot) => {
      const rts = startCamera(castleView(slot), aspect);
      const c = CASTLE_POS[slot];
      const around = (r: number, a: number): Vec => ({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
      const castle = SLOTS.map((k) => around(CASTLE.radius, (k * Math.PI) / 2));
      const behind = around(BASE.groundRadius, Math.atan2(c.y - CENTER.y, c.x - CENTER.x));
      for (const p of [...castle, behind, ...baseGates(slot).flatMap((g) => g.towers), CENTER]) {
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

describe('clădirile tale, apăsate pe hartă', () => {
  const SLOT = 2;
  const player = new Simulation({ civs: ['romani', 'daci', 'egipteni', 'vikingi'], humanSlot: SLOT, seed: 1 }).players[SLOT];
  const picker = new BuildingPicker(player);
  const screen = { left: 0, top: 0, width: 1280, height: 720 } as DOMRect;
  /** Pixelul unde se vede un punct de pe hartă. */
  const pixel = (camera: THREE.PerspectiveCamera, p: Vec) => {
    const q = new THREE.Vector3(wx(p.x), 0, wz(p.y)).project(camera);
    return [((q.x + 1) / 2) * screen.width, ((1 - q.y) / 2) * screen.height] as const;
  };

  it('se alege clădirea de sub cursor: castelul sau baraca de pe un culoar', () => {
    const { camera } = startCamera(castleView(SLOT));
    camera.updateMatrixWorld();
    expect(picker.at(...pixel(camera, player.castle), camera, screen)).toBe('castle');
    for (const b of player.barracks) expect(picker.at(...pixel(camera, b), camera, screen)).toBe(b.lane);
    // Un turn sau un loc gol nu aleg nimic.
    expect(picker.at(...pixel(camera, CENTER), camera, screen)).toBeNull();
  });

  it('o clădire rămasă în spatele camerei nu se poate alege', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 1, 6000);
    const c = player.castle;
    // Jos, chiar în fața castelului, cu el în spate: în față se vede doar baraca din mijloc.
    camera.position.set(wx(c.x), 60, wz(c.y) - 70);
    camera.lookAt(wx(c.x), 0, wz(c.y) - 400);
    camera.updateMatrixWorld();
    const picked = new Set<FortressBuilding | null>();
    for (let x = 0; x <= screen.width; x += 40) for (let y = 0; y <= screen.height; y += 40) picked.add(picker.at(x, y, camera, screen));
    expect([...picked].filter((b) => b !== null)).toEqual([0]);
  });
});

describe('coborârea camerei la începutul meciului din multiplayer', () => {
  /** Încă n-a ajuns: camera e mai sus decât în vederea castelului (aceeași înălțime pentru toate pozițiile). */
  const stillAbove = (rts: RtsCamera) => rts.camera.position.y > startCamera(castleView(0)).camera.position.y + 100;

  // Pe tableta ținută în picioare nu încap și cele din lateral: de atât de sus le-ar acoperi ceața.
  describe.each(['laptop', 'telefon', 'jumătate de ecran'] as const)('pe %s', (screen) => {
    it.each(SLOTS)('de pe poziția %i se văd întâi toate castelele, întregi, cu al tău jos pe mijloc', (slot) => {
      const rts = startCamera(castleView(slot), SCREENS[screen], true);
      const mine = onScreen(rts, CASTLE_POS[slot]);
      expect(mine.x).toBeCloseTo(0);
      for (const s of SLOTS) {
        if (s !== slot) expect(onScreen(rts, CASTLE_POS[s]).y).toBeGreaterThan(mine.y + 0.5);
        for (const tower of baseGates(s).flatMap((g) => g.towers)) {
          const at = onScreen(rts, tower);
          expect(Math.abs(at.x)).toBeLessThan(1);
          expect(Math.abs(at.y)).toBeLessThan(1);
        }
      }
    });
  });

  it.each(SLOTS)('apoi camera coboară singură la castelul de pe poziția %i, în cel mult două secunde, și rămâne acolo', (slot) => {
    const rts = startCamera(castleView(slot), SCREENS.laptop, true);
    expect(stillAbove(rts)).toBe(true);
    let height = rts.camera.position.y;
    for (let i = 0; i < 120; i++) {
      rts.update(1 / 60);
      expect(rts.camera.position.y).toBeLessThanOrEqual(height); // doar coboară
      height = rts.camera.position.y;
      const mine = onScreen(rts, CASTLE_POS[slot]); // castelul tău rămâne pe ecran tot drumul
      expect(mine.x).toBeCloseTo(0);
      expect(Math.abs(mine.y)).toBeLessThan(0.7);
    }
    expectSameView(rts, startCamera(castleView(slot)));
    const end = rts.camera.position.clone();
    run(1, rts);
    expect(rts.camera.position.distanceTo(end)).toBeCloseTo(0);
  });

  it('stă o clipă pe toată harta înainte să coboare', () => {
    const rts = startCamera(castleView(0), SCREENS.laptop, true);
    const top = rts.camera.position.clone();
    run(0.5, rts);
    expect(stillAbove(rts)).toBe(true);
    expect(rts.camera.position.distanceTo(top)).toBeCloseTo(0);
  });

  it.each([
    ['dai zoom', () => dom.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 200 }))],
    ['tragi harta', () => {
      pointer('pointerdown', 10, 10, dom);
      pointer('pointermove', 10.1, 10.2);
      pointer('pointerup', 10.1, 10.2);
    }],
    ['apeși o săgeată', () => key('keydown', 'ArrowUp')],
    ['rotești cu Q', () => key('keydown', 'KeyQ')],
  ])('dacă %s în timpul ei, ești deja la castel și camera te ascultă pe tine', (_name, move) => {
    const rts = startCamera(castleView(0), SCREENS.laptop, true);
    const usual = startCamera(castleView(0)); // aceeași mișcare, fără coborâre
    const home = usual.camera.position.clone();
    run(0.9, rts, usual);
    expect(stillAbove(rts)).toBe(true);
    move();
    run(0.2, rts, usual);
    expect(usual.camera.position.distanceTo(home)).toBeGreaterThan(10);
    expectSameView(rts, usual);
  });

  it('o atingere fără mișcare nu o întrerupe', () => {
    const untouched = startCamera(castleView(0), SCREENS.telefon, true);
    run(1.1, untouched);
    const position = untouched.camera.position.clone();

    const rts = startCamera(castleView(0), SCREENS.telefon, true);
    run(0.9, rts);
    pointer('pointerdown', 10, 10, dom);
    pointer('pointermove', 10, 10); // browserul îl trimite și când se schimbă doar apăsarea
    pointer('pointerup', 10, 10);
    run(0.2, rts);
    expect(stillAbove(rts)).toBe(true);
    expect(rts.camera.position.distanceTo(position)).toBeCloseTo(0);
  });

  it('H te duce direct la castel', () => {
    const rts = startCamera(castleView(3), SCREENS.laptop, true);
    run(0.9, rts);
    expect(stillAbove(rts)).toBe(true);
    key('keydown', 'KeyH');
    rts.update(1 / 60);
    expectSameView(rts, startCamera(castleView(3)));
  });
});

/** Cât știe un element de pagină ca să-și poată pune camera butoanele peste hartă. */
class FakeElement extends EventTarget {
  readonly children: FakeElement[] = [];
  className = '';
  title = '';
  innerHTML = '';
  parentElement: FakeElement | null = null;
  setAttribute(): void {}
  append(...elements: FakeElement[]): void {
    this.children.push(...elements);
  }
  contains(other: FakeElement): boolean {
    return other === this || this.children.some((c) => c.contains(other));
  }
}

describe('butonul cu castelul, de pe hartă (telefon)', () => {
  let map: FakeElement;
  /** Ce se află sub deget când se ridică de pe ecran. */
  let under: FakeElement;
  beforeEach(() => {
    vi.stubGlobal('document', { createElement: () => new FakeElement(), elementFromPoint: () => under });
    map = new FakeElement();
    const canvas = new FakeElement();
    canvas.parentElement = map;
    dom = canvas;
  });
  const buttons = () => map.children.flatMap((box) => box.children);
  const castleButton = () => buttons().find((b) => b.title === 'Move camera to your castle');

  /** Meci de multiplayer în care te-ai uitat deja în altă parte a hărții. */
  function lookAway(): RtsCamera {
    const rts = startCamera(castleView(1));
    dom.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 400 }));
    key('keydown', 'KeyQ');
    run(0.5, rts);
    key('keyup', 'KeyQ');
    return rts;
  }

  it('în multiplayer te duce înapoi la castelul tău, oriunde ai fi mutat camera', () => {
    const rts = lookAway();
    castleButton()!.dispatchEvent(new Event('click'));
    rts.update(1 / 60);
    expectSameView(rts, startCamera(castleView(1)));
  });

  it('merge și când browserul nu trimite click: alt deget e pe hartă sau atingerea închide o explicație „i”', () => {
    const rts = lookAway();
    under = castleButton()!;
    pointer('pointerup', 30, 350, castleButton());
    rts.update(1 / 60);
    expectSameView(rts, startCamera(castleView(1)));
  });

  it('dacă tragi degetul de pe buton și îl ridici în altă parte, camera rămâne unde e', () => {
    const rts = lookAway();
    const position = rts.camera.position.clone();
    under = map;
    pointer('pointerup', 200, 200, castleButton());
    rts.update(1 / 60);
    expect(rts.camera.position.distanceTo(position)).toBeCloseTo(0);
  });

  it('în singleplayer nu apare: rămân doar butoanele de rotire', () => {
    startCamera();
    expect(buttons().map((b) => b.title)).toEqual(['Rotate camera left', 'Rotate camera right']);
  });
});
