// Modelele 3D (fără browser): fiecare unitate și clădire le are, pachetele rămân mici, iar pe ecran unitățile înghesuite
// se depărtează fără ca simularea să se schimbe.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIM_DT } from '../src/game/config';
import { PLAYABLE_CIVS, UNIT_KINDS } from '../src/game/civs';
import type { Simulation } from '../src/game/sim';
import { Glide, StepClock } from '../src/render3d/glide';
import { Pack, type BuildingPart, type Shape } from '../src/render3d/models/pack';
import { Spacing, type Body, type Solid } from '../src/render3d/spacing';

const DIR = join(import.meta.dirname, '../art');
const files = readdirSync(DIR).filter((f) => f.endsWith('.pack'));

function open(name: string): Pack {
  const raw = gunzipSync(readFileSync(join(DIR, `${name}.pack`)));
  return new Pack(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
}

/**
 * Triunghiurile se leagă doar de vârfuri care există, iar fiecare variantă e mai simplă decât cea dinainte. Fiecare vârf
 * știe încotro privește: altfel s-ar desena negru.
 */
function expectSound(shape: Shape, verts: number): void {
  const { array: n } = shape.attributes.normal;
  let blind = 0;
  for (let i = 0; i < n.length; i += 3) if (!n[i] && !n[i + 1] && !n[i + 2]) blind++;
  expect(blind).toBe(0);
  for (const lod of shape.lods) expect(Math.max(...lod.array)).toBeLessThan(verts);
  const sizes = shape.lods.map((l) => l.count);
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
}

describe('3D models', () => {
  it.each(PLAYABLE_CIVS.map((c) => c.id))('has every unit and building of %s', (civ) => {
    const pack = open(civ);
    const def = PLAYABLE_CIVS.find((c) => c.id === civ)!;
    // Al doilea erou nu are model propriu: e desenat cu modelul unei unități (lookLike), care trebuie să existe.
    expect(def.heroes[1].lookLike).toBeDefined();
    expect(pack.head.soldiers.hero2).toBeUndefined();
    for (const kind of UNIT_KINDS.filter((k) => k !== 'hero2')) {
      const info = pack.head.soldiers[kind]!;
      expect(info, `${civ} ${kind}`).toBeDefined();
      expectSound(pack.soldier(info), info.verts);
      expect(Object.keys(info.clips)).toEqual(expect.arrayContaining(['idle', 'walk', 'attack', 'death']));
      expect(info.stride).toBeGreaterThan(5);
      expect(info.hit).toBeGreaterThanOrEqual(0);
      expect(info.hit).toBeLessThanOrEqual(1);
      // Un om are 17,5 unități; un călăreț sau o mașină de asediu, cel mult de vreo două ori mai mult.
      expect(info.top).toBeGreaterThan(14);
      expect(info.top).toBeLessThan(40);
      // Textura și masca pentru culoarea jucătorului.
      expect(Object.keys(pack.head.images)).toEqual(expect.arrayContaining([kind, `${kind}_m`]));
    }
    for (const part of ['castle', 'tower', 'barracks', 'wall'] satisfies BuildingPart[]) {
      const info = pack.head.buildings[part]!;
      expect(info, `${civ} ${part}`).toBeDefined();
      expectSound(pack.shape(info), info.verts);
    }
  });

  it('stays a small download', () => {
    expect(files).toHaveLength(5);
    const total = files.reduce((sum, f) => sum + statSync(join(DIR, f)).size, 0);
    expect(total).toBeLessThan(3.3 * 1024 * 1024);
  });
});

describe('downloading the models', () => {
  const good = () => new Response(readFileSync(join(DIR, 'harta.pack')));
  const page = () => new Response('<html>Log in to the Wi-Fi</html>');
  let kept: Map<string, Response>;
  let server: () => Response | Promise<Response>;
  let downloads: number;
  let library: typeof import('../src/render3d/models/library');

  beforeEach(async () => {
    kept = new Map();
    downloads = 0;
    server = good;
    vi.stubEnv('DEV', false);
    vi.stubGlobal('caches', {
      open: async () => ({ match: async (url: string) => kept.get(url)?.clone(), put: async (url: string, res: Response) => void kept.set(url, res) }),
    });
    vi.stubGlobal('fetch', async () => {
      downloads++;
      return server();
    });
    // Fiecare test pornește ca o pagină abia deschisă.
    vi.resetModules();
    library = await import('../src/render3d/models/library');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('downloads a pack once and keeps it for the next visit', async () => {
    await library.loadPack('harta');
    await library.loadPack('harta');
    vi.resetModules();
    await (await import('../src/render3d/models/library')).loadPack('harta');
    expect(downloads).toBe(1);
  });

  it('never keeps a file that is not a pack, and replaces a kept copy that went bad', async () => {
    server = page;
    await expect(library.loadPack('harta')).rejects.toThrow();
    expect(kept.size).toBe(0);

    server = good;
    await library.loadPack('harta');
    const [url] = kept.keys();
    kept.set(url, page());
    vi.resetModules();
    await (await import('../src/render3d/models/library')).loadPack('harta');
    expect(downloads).toBe(3);
    expect((await kept.get(url)!.arrayBuffer()).byteLength).toBeGreaterThan(100_000);
  });

  it('tells Settings when the models are missing, and tries again at the next match', async () => {
    const seen: string[] = [];
    library.onModelsChange(() => seen.push(library.modelsStatus()));
    server = () => Promise.reject(new Error('offline'));
    await expect(library.loadPack('harta')).rejects.toThrow('offline');
    server = good;
    await library.loadPack('harta');
    expect(seen).toEqual(['loading', 'missing', 'loading', 'ready']);
  });

  it('downloads the pack when the browser cannot look for a kept copy', async () => {
    vi.stubGlobal('caches', { open: async () => ({ match: () => Promise.reject(new Error('blocked')), put: async () => {} }) });
    await library.loadPack('harta');
    expect(library.modelsStatus()).toBe('ready');
  });

  it('asks for nothing in a browser that cannot unpack the models', async () => {
    vi.stubGlobal('DecompressionStream', undefined);
    await expect(library.loadPack('harta')).rejects.toThrow('cannot unpack');
    expect(library.modelsStatus()).toBe('missing');
    expect(downloads).toBe(0);
  });

  it('forgets an older failure once the models can be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const use = vi.fn();
    const read = vi.fn().mockRejectedValueOnce(new Error('out of memory')).mockResolvedValue('trees');
    for (const status of ['missing', 'ready']) {
      library.withModels('harta', read, use);
      await vi.waitFor(() => expect(library.modelsStatus()).toBe(status));
    }
    expect(use.mock.calls).toEqual([['trees']]);
    warn.mockRestore();
  });
});

describe('smooth movement between simulation steps', () => {
  /** Un ceas pus la `time` secunde de simulare, când pe ecran suntem la `view`. */
  const at = (clock: StepClock, time: number, view: number) => clock.update({ time } as Simulation, view);

  it('moves evenly from one step to the next, however many frames are drawn in between', () => {
    const clock = new StepClock();
    const glide = new Glide(0, 0);
    at(clock, 0, 0);
    const drawn: number[] = [];
    for (let step = 1; step <= 3; step++) {
      for (let frame = 0; frame < 4; frame++) {
        at(clock, step * SIM_DT, (step - 1 + frame / 4) * SIM_DT);
        glide.update(step * 8, 0, clock);
        drawn.push(glide.x);
      }
    }
    drawn.forEach((x, i) => expect(x).toBeCloseTo(i * 2));
  });

  it('does not jump when a frame covers several steps, as at 4x speed', () => {
    const clock = new StepClock();
    const glide = new Glide(0, 0);
    at(clock, 0, 0);
    at(clock, 4 * SIM_DT, 3.5 * SIM_DT);
    glide.update(40, 0, clock);
    expect(glide.x).toBeCloseTo(35);
  });
});

describe('spacing on screen', () => {
  const body = (id: number, x: number, y: number, long = 4, wide = 4): Body => ({ id, at: { x, y }, dx: 0, dy: 0, x, y, heading: 0, long, wide, still: 0 });
  /** O secundă la 60 de cadre. */
  function settle(bodies: Body[], solids: Solid[] = []): void {
    const spacing = new Spacing();
    for (let i = 0; i < 60; i++) {
      spacing.begin();
      for (const b of bodies) spacing.add(b);
      spacing.settle(1 / 60, solids);
    }
  }

  it('moves overlapping units apart, but only on screen', () => {
    const a = body(1, 500, 500);
    const b = body(2, 503, 500);
    settle([a, b]);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(9);
    expect([a.at, b.at]).toEqual([{ x: 500, y: 500 }, { x: 503, y: 500 }]);
  });

  it('makes soldiers step aside for a chariot, not the other way round', () => {
    const chariot = body(1, 500, 500, 18, 7);
    const soldier = body(2, 500, 504);
    settle([chariot, soldier]);
    const moved = (b: Body) => Math.hypot(b.x - b.at.x, b.y - b.at.y);
    expect(moved(soldier)).toBeGreaterThan(5 * moved(chariot));
  });

  it('keeps units out of buildings and lets them return to their place', () => {
    const tower: Solid = { x: 500, y: 500, heading: 0, long: 14, wide: 14 };
    const unit = body(1, 510, 500);
    settle([unit], [tower]);
    expect(unit.x).toBeGreaterThan(515);
    for (let i = 0; i < 5; i++) settle([unit]);
    expect(unit.x).toBeCloseTo(510, 0);
  });
});
