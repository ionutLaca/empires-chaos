// Camera la începutul meciului (fără browser): fiecare jucător își vede cetatea în prim plan, după ce camera coboară de la
// toată harta. Cât de sus și până unde se poate duce camera. Și clădirile care se aleg apăsându-le pe hartă.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FortressBuilding } from '../src/fortress';
import { BASE, CASTLE, TOWER } from '../src/game/config';
import { BACK_WALL, CASTLE_POS, CENTER, CORNER_POS, baseGates, laneName, type Vec } from '../src/game/map';
import { Simulation } from '../src/game/sim';
import { BuildingPicker } from '../src/render3d/buildingPicker';
import { RtsCamera } from '../src/render3d/camera';
import { wx, wz } from '../src/render3d/coords';
import { FOREST } from '../src/render3d/materials';
import { Eye } from '../src/render3d/models/eye';

const SLOTS = [0, 1, 2, 3];
/** Lățime / înălțime pentru hartă: pe laptop și pe tabletă panoul stă în dreapta; pe telefon harta e pătrată. */
const SCREENS = { laptop: 1076 / 768, telefon: 1, 'jumătate de ecran': 670 / 950, 'tabletă în picioare': 530 / 1180 };

let dom: EventTarget;
beforeEach(() => {
  dom = new EventTarget();
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

/**
 * Camera adevărată din joc, pentru jucătorul de pe poziția `slot` (fără ea, cineva care doar privește); în loc de pagină
 * primește două obiecte care știu doar să trimită evenimente.
 */
function startCamera(slot?: number, aspect = SCREENS.laptop, intro = false): RtsCamera {
  const rts = new RtsCamera(dom as HTMLElement, slot, intro);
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

/** Rotița mouse-ului: în jos (pozitiv) te depărtezi. */
const wheel = (deltaY: number) => dom.dispatchEvent(Object.assign(new Event('wheel'), { deltaY }));

/** Depărtează camera de `times` ori. */
function zoomOut(rts: RtsCamera, times: number): void {
  wheel(Math.log(times) / 0.0012);
  rts.update(0);
}

/** Lasă camerele să meargă `seconds` secunde, câte 60 de cadre pe secundă. */
function run(seconds: number, ...cameras: RtsCamera[]): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) for (const rts of cameras) rts.update(1 / 60);
}

function expectSameView(a: RtsCamera, b: RtsCamera): void {
  expect(a.camera.position.distanceTo(b.camera.position)).toBeCloseTo(0);
  expect(a.camera.quaternion.angleTo(b.camera.quaternion)).toBeCloseTo(0);
}

describe('camera la începutul meciului', () => {
  describe.each(Object.entries(SCREENS))('pe %s', (_screen, aspect) => {
    it.each(SLOTS)('jucătorul de pe poziția %i își vede castelul jos, pe mijloc, cel mai aproape', (slot) => {
      const rts = startCamera(slot, aspect);
      const mine = onScreen(rts, CASTLE_POS[slot]);
      expect(mine.x).toBeCloseTo(0);
      expect(mine.y).toBeLessThan(-0.2);
      for (const other of SLOTS.filter((s) => s !== slot))
        expect(distanceTo(rts, CASTLE_POS[slot])).toBeLessThan(distanceTo(rts, CASTLE_POS[other]) / 1.5);
    });

    it.each(SLOTS)('de pe poziția %i încape pe ecran toată cetatea: castelul, barăcile, turnurile și zidul din spate', (slot) => {
      const rts = startCamera(slot, aspect);
      const c = CASTLE_POS[slot];
      const around = (p: Vec, r: number, a: number): Vec => ({ x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r });
      const allRound = (p: Vec, r: number): Vec[] => SLOTS.map((k) => around(p, r, (k * Math.PI) / 2));
      const gates = baseGates(slot);
      const wall = around(c, BACK_WALL.radius + BASE.wallHalfThickness, Math.atan2(c.y - CENTER.y, c.x - CENTER.x));
      const towers = gates.flatMap((g) => g.towers.flatMap((t) => allRound(t, TOWER.radius)));
      for (const p of [...allRound(c, CASTLE.radius), ...gates.map((g) => g.barracks), ...towers, wall]) {
        const at = onScreen(rts, p);
        expect(Math.abs(at.x)).toBeLessThan(1);
        expect(Math.abs(at.y)).toBeLessThan(1);
      }
    });
  });

  it.each(Object.entries({ ...SCREENS, 'telefon pe lat': 1.8 }))('pe %s, numele castelelor se văd de sus și dispar la castelul tău', (_screen, aspect) => {
    const names = (rts: RtsCamera): number => {
      const eye = new Eye();
      eye.look(rts.camera, 800);
      return eye.names;
    };
    const rts = startCamera(0, aspect, true);
    expect(names(rts)).toBe(1);
    run(3, rts);
    expect(names(rts)).toBe(0);
    // Puțin mai sus sunt transparente, iar de la 1,3 ori depărtarea de acasă, întregi.
    zoomOut(rts, 1.2);
    expect(names(rts)).toBeGreaterThan(0.2);
    expect(names(rts)).toBeLessThan(0.8);
    zoomOut(rts, 1.1);
    expect(names(rts)).toBe(1);
  });

  it.each(SLOTS)('de pe poziția %i, barăcile Left / Middle / Right sunt pe ecran unde spune numele', (slot) => {
    const rts = startCamera(slot, SCREENS.telefon);
    const x = Object.fromEntries(baseGates(slot).map((g) => [laneName(slot, g.lane), onScreen(rts, g.barracks).x]));
    expect(x.Left).toBeLessThan(-0.4);
    expect(x.Middle).toBeCloseTo(0);
    expect(x.Right).toBeGreaterThan(0.4);
  });

  it('când harta își schimbă forma (întorci telefonul), cetatea încape iar; dacă ai dat zoom, rămâne depărtarea ta', () => {
    const upright = SCREENS['tabletă în picioare'];
    const rts = startCamera(2, SCREENS.laptop);
    rts.setAspect(upright);
    rts.update(0);
    expectSameView(rts, startCamera(2, upright));

    dom.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -400 }));
    rts.update(0);
    const zoomed = rts.camera.position.clone();
    rts.setAspect(SCREENS.laptop);
    rts.update(0);
    expect(rts.camera.position.distanceTo(zoomed)).toBeCloseTo(0);
  });

  it('ține minte că ai dus camera la lupte și că te-ai întors, cu H sau trăgând harta, pentru indicațiile de pe hartă', () => {
    const go = (rts: RtsCamera, code: string, seconds: number) => {
      key('keydown', code);
      run(seconds, rts);
      key('keyup', code);
    };
    for (const comeBack of [() => key('keydown', 'KeyH'), (rts: RtsCamera) => go(rts, 'KeyS', 0.9)]) {
      const rts = startCamera(1);
      const learned = () => [rts.wentAway, rts.cameBack];
      wheel(9999); // de sus, dar tot deasupra castelului
      wheel(-9999);
      expect(learned()).toEqual([false, false]);
      rts.reset();
      go(rts, 'KeyW', 0.9);
      expect(learned()).toEqual([true, false]);
      comeBack(rts);
      expect(learned()).toEqual([true, true]);
      rts.dispose();
    }
  });

  it('H readuce camera la castelul tău, oriunde ai fi mutat-o', () => {
    const rts = startCamera(1);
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

  it('cine doar privește un meci între calculatoare vede piața din mijloc, de cât mai sus, cu sudul jos', () => {
    const rts = startCamera();
    const center = onScreen(rts, CENTER);
    expect(center.x).toBeCloseTo(0);
    expect(center.y).toBeCloseTo(0);
    expect(onScreen(rts, CASTLE_POS[2]).y).toBeLessThan(center.y);
    const { y } = rts.camera.position;
    wheel(9999);
    rts.update(0);
    expect(rts.camera.position.y).toBeCloseTo(y);
  });
});

describe('cât de sus și până unde se duce camera', () => {
  const WIDE = { ...SCREENS, 'telefon pe lat': 1260 / 694, 'monitor lat': 2.4 };
  /** Cât de departe e camera de punctul din mijlocul ecranului. */
  const distance = (rts: RtsCamera) => rts.camera.position.y / -rts.camera.getWorldDirection(new THREE.Vector3()).y;
  /** Punctul de pe sol care se vede la (x, y) pe ecran (de la -1 la 1). */
  function ground(rts: RtsCamera, x: number, y: number): THREE.Vector3 {
    rts.camera.updateMatrixWorld();
    const from = rts.camera.position;
    const ray = new THREE.Vector3(x, y, 0.5).unproject(rts.camera).sub(from);
    return from.clone().addScaledVector(ray, -from.y / ray.y);
  }
  /** O cameră dusă până la capătul hărții, pe direcția tastelor date, după ce s-a rotit `turn` secunde. */
  function atTheEdge(aspect: number, zoom: number, keys: string[], turn = 0): RtsCamera {
    const rts = startCamera(undefined, aspect);
    wheel(zoom);
    key('keydown', 'KeyQ');
    rts.update(turn);
    key('keyup', 'KeyQ');
    for (const k of keys) key('keydown', k);
    run(4, rts);
    for (const k of keys) key('keyup', k);
    return rts;
  }

  // Depărtările din capturile trimise de utilizator, cu telefonul ținut în picioare și pe lat.
  it.each([
    ['în picioare', SCREENS.telefon, 1180],
    ['pe lat', WIDE['telefon pe lat'], 930],
  ])('cu telefonul %s, zoom out se oprește la nivelul ales', (_name, aspect, level) => {
    const rts = startCamera(2, aspect);
    wheel(9999);
    rts.update(0);
    expect(Math.abs(distance(rts) - level)).toBeLessThan(level * 0.01);
  });

  it('când întorci telefonul pe lat, camera coboară la limita de acolo', () => {
    const rts = startCamera(2, SCREENS.telefon);
    wheel(9999);
    rts.setAspect(WIDE['telefon pe lat']);
    rts.update(0);
    expect(distance(rts)).toBeLessThan(940);
  });

  // Pe un monitor foarte lat, colțurile ecranului pot ajunge dincolo de capăt: acolo pădurea e deja de culoarea fundalului.
  it.each(Object.entries(WIDE).filter(([, aspect]) => aspect < 2))('pe %s nu se vede niciodată capătul pădurii, oriunde ai duce și ai roti camera', (_screen, aspect) => {
    for (const zoom of [9999, 0, -500, -1500, -9999])
      for (const turn of [0, 0.3, 0.5])
        for (const keys of [['KeyW'], ['KeyS'], ['KeyA'], ['KeyW', 'KeyD'], ['KeyS', 'KeyA']]) {
          const rts = atTheEdge(aspect, zoom, keys, turn);
          for (const x of [-1, 1])
            for (const y of [-1, 1]) {
              const p = ground(rts, x, y);
              expect(Math.hypot(p.x, p.z)).toBeLessThan(FOREST.to);
            }
          rts.dispose();
        }
  });

  it.each(Object.entries(WIDE))('pe %s, de sus, poți aduce orice castel în mijloc și vezi orice colț al culoarelor', (_screen, aspect) => {
    const toward = [['KeyW'], ['KeyD'], ['KeyS'], ['KeyA']];
    for (const slot of SLOTS) {
      const castle = atTheEdge(aspect, 9999, toward[slot]);
      expect(onScreen(castle, CASTLE_POS[slot]).length()).toBeLessThan(1.05); // z e adâncimea, aproape 1
      castle.dispose();
      const corner = atTheEdge(aspect, 9999, [...toward[slot], ...toward[(slot + 1) % 4]]);
      const at = onScreen(corner, CORNER_POS[slot]);
      expect(Math.max(Math.abs(at.x), Math.abs(at.y))).toBeLessThan(0.95);
      corner.dispose();
    }
  });

  it.each(Object.entries(WIDE))('pe %s, soldații au culoarea jucătorului doar de sus de tot, nu și de la castel', (_screen, aspect) => {
    const rts = startCamera(2, aspect);
    const eye = new Eye();
    const tint = (): number => {
      rts.update(0);
      eye.look(rts.camera, 700);
      return eye.tint.value;
    };
    expect(tint()).toBe(0);
    wheel(9999);
    expect(tint()).toBeCloseTo(0.72);
    wheel(-130); // puțin mai aproape
    expect(tint()).toBeLessThan(0.3);
    wheel(-100);
    expect(tint()).toBe(0);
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
    const { camera } = startCamera(SLOT);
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

describe('coborârea camerei la începutul meciului', () => {
  /** Încă n-a ajuns: camera e mai sus decât în vederea castelului (aceeași înălțime pentru toate pozițiile). */
  const stillAbove = (rts: RtsCamera) => rts.camera.position.y > startCamera(0).camera.position.y + 100;

  // Pe tableta ținută în picioare nu încap și cele din lateral: de atât de sus le-ar acoperi ceața.
  describe.each(['laptop', 'telefon', 'jumătate de ecran'] as const)('pe %s', (screen) => {
    it.each(SLOTS)('de pe poziția %i se văd întâi toate castelele, întregi, cu al tău jos pe mijloc', (slot) => {
      const rts = startCamera(slot, SCREENS[screen], true);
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
    const rts = startCamera(slot, SCREENS.laptop, true);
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
    expectSameView(rts, startCamera(slot));
    const end = rts.camera.position.clone();
    run(1, rts);
    expect(rts.camera.position.distanceTo(end)).toBeCloseTo(0);
  });

  it('stă o clipă pe toată harta înainte să coboare', () => {
    const rts = startCamera(0, SCREENS.laptop, true);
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
    const rts = startCamera(0, SCREENS.laptop, true);
    const usual = startCamera(0); // aceeași mișcare, fără coborâre
    const home = usual.camera.position.clone();
    run(0.9, rts, usual);
    expect(stillAbove(rts)).toBe(true);
    move();
    run(0.2, rts, usual);
    expect(usual.camera.position.distanceTo(home)).toBeGreaterThan(10);
    expectSameView(rts, usual);
  });

  it('o atingere fără mișcare nu o întrerupe', () => {
    const untouched = startCamera(0, SCREENS.telefon, true);
    run(1.1, untouched);
    const position = untouched.camera.position.clone();

    const rts = startCamera(0, SCREENS.telefon, true);
    run(0.9, rts);
    pointer('pointerdown', 10, 10, dom);
    pointer('pointermove', 10, 10); // browserul îl trimite și când se schimbă doar apăsarea
    pointer('pointerup', 10, 10);
    run(0.2, rts);
    expect(stillAbove(rts)).toBe(true);
    expect(rts.camera.position.distanceTo(position)).toBeCloseTo(0);
  });

  it('H te duce direct la castel', () => {
    const rts = startCamera(3, SCREENS.laptop, true);
    run(0.9, rts);
    expect(stillAbove(rts)).toBe(true);
    key('keydown', 'KeyH');
    rts.update(1 / 60);
    expectSameView(rts, startCamera(3));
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
  const castleButton = () => map.children.find((b) => b.title === 'Move camera to your castle');

  /** Un meci în care te-ai uitat deja în altă parte a hărții. */
  function lookAway(): RtsCamera {
    const rts = startCamera(1);
    dom.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: 400 }));
    key('keydown', 'KeyQ');
    run(0.5, rts);
    key('keyup', 'KeyQ');
    return rts;
  }

  it('te duce înapoi la castelul tău, oriunde ai fi mutat camera', () => {
    const rts = lookAway();
    castleButton()!.dispatchEvent(new Event('click'));
    rts.update(1 / 60);
    expectSameView(rts, startCamera(1));
  });

  it('merge și când browserul nu trimite click: alt deget e pe hartă sau atingerea închide o explicație „i”', () => {
    const rts = lookAway();
    under = castleButton()!;
    pointer('pointerup', 30, 350, castleButton());
    rts.update(1 / 60);
    expectSameView(rts, startCamera(1));
  });

  it('dacă tragi degetul de pe buton și îl ridici în altă parte, camera rămâne unde e', () => {
    const rts = lookAway();
    const position = rts.camera.position.clone();
    under = map;
    pointer('pointerup', 200, 200, castleButton());
    rts.update(1 / 60);
    expect(rts.camera.position.distanceTo(position)).toBeCloseTo(0);
  });

  it('e singurul buton de pe hartă, iar cine doar privește nu are castel, deci nici buton', () => {
    startCamera();
    expect(map.children).toHaveLength(0);
    startCamera(1);
    expect(map.children).toEqual([castleButton()]);
  });
});
