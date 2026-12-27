import type { SimEvent } from '../game/sim';
import { noteToMidi as n } from './score';
import { bell, coin, drumRoll, frameDrum, horn, rumble, thud, whoosh } from './synth';

/** Efectele sonore ale jocului. */
export type SoundId =
  | 'wave'
  | 'tower'
  | 'castle'
  | 'wrath'
  | 'hero'
  | 'heroDied'
  | 'levelUp'
  | 'coin'
  | 'reinforcements'
  | 'monument'
  | 'formations'
  | 'victory'
  | 'defeat';

export const SOUND_IDS: SoundId[] = [
  'wave',
  'tower',
  'castle',
  'wrath',
  'hero',
  'heroDied',
  'levelUp',
  'coin',
  'reinforcements',
  'monument',
  'formations',
  'victory',
  'defeat',
];

/** Un sunet de pus și cât de tare (1 = ce te privește direct; mai încet ce se întâmplă între ceilalți). */
export interface SoundCue {
  id: SoundId;
  gain: number;
}

/** Cât de tare se aud evenimentele dintre ceilalți jucători, față de cele care te privesc. */
const OTHERS = 0.45;

/**
 * Ce sunete pornește un eveniment din meci. Doar evenimentele importante au sunet (fără lovituri și săgeți,
 * care ar fi sute pe secundă). `localSlot` = jucătorul din acest browser (-1 când doar privești).
 */
export function soundsFor(e: SimEvent, localSlot: number): SoundCue[] {
  const mine = (slot: number) => slot === localSlot;
  const near = (...slots: number[]) => (slots.some(mine) || localSlot < 0 ? 1 : OTHERS);
  switch (e.type) {
    case 'wave':
      return [{ id: 'wave', gain: 0.6 }];
    case 'towerDestroyed':
    case 'barracksDestroyed':
      return [{ id: 'tower', gain: near(e.slot, e.by) }];
    case 'rebuildStarted':
      return mine(e.slot) ? [{ id: 'coin', gain: 1 }] : [];
    case 'barracksRebuilt':
      return mine(e.slot) ? [{ id: 'levelUp', gain: 1 }] : [];
    case 'castleDestroyed':
      // Castelul tău căzut: prăbușirea și tânguirea înfrângerii.
      return mine(e.slot) ? [{ id: 'castle', gain: 1 }, { id: 'defeat', gain: 1 }] : [{ id: 'castle', gain: near(e.by) }];
    case 'wrath':
      return [{ id: 'wrath', gain: near(e.slot) }];
    case 'hero':
      return [{ id: 'hero', gain: near(e.slot, e.lane) }];
    case 'heroDied':
      return [{ id: 'heroDied', gain: near(e.slot, e.by) }];
    case 'heroLevel':
      return mine(e.slot) ? [{ id: 'levelUp', gain: 0.8 }] : [];
    case 'upgrade':
      if (!mine(e.slot)) return [];
      return [{ id: e.id === 'tier' ? 'levelUp' : 'coin', gain: 1 }];
    case 'reinforcements':
      return mine(e.slot) ? [{ id: 'reinforcements', gain: 1 }] : [];
    case 'monument':
      return e.level > 0 ? [{ id: 'monument', gain: near(e.slot) }] : [];
    case 'formationChoice':
      return [{ id: 'formations', gain: 1 }];
    case 'gameOver':
      // Înfrângerea s-a auzit deja când a căzut castelul tău; la final, doar câștigătorul primește fanfara.
      if (localSlot >= 0 && !mine(e.winner)) return [];
      return [{ id: 'victory', gain: 1 }];
    default:
      return [];
  }
}

/** Cât de des poate porni același sunet (secunde): mai multe turnuri căzute deodată nu se adună într-un vuiet. */
export const MIN_GAP: Record<SoundId, number> = {
  wave: 2,
  tower: 0.35,
  castle: 1,
  wrath: 0.4,
  hero: 0.5,
  heroDied: 0.4,
  levelUp: 0.3,
  coin: 0.08,
  reinforcements: 0.5,
  monument: 2,
  formations: 2,
  victory: 3,
  defeat: 3,
};

/** Cântă efectul `id` la momentul `t`, cu volumul `v`. */
export function playSound(ctx: BaseAudioContext, out: AudioNode, id: SoundId, t: number, v: number): void {
  switch (id) {
    case 'wave':
      // Cornul care cheamă valul: două note, a doua ținută.
      horn(ctx, out, t, n('D3'), 0.22, 0.7 * v);
      horn(ctx, out, t + 0.25, n('A3'), 0.7, 0.8 * v);
      break;
    case 'tower':
      thud(ctx, out, t, v, 0.5);
      rumble(ctx, out, t + 0.02, 0.9, 1.3 * v, 900);
      break;
    case 'castle':
      thud(ctx, out, t, v, 1.1);
      rumble(ctx, out, t, 2.6, v, 600);
      thud(ctx, out, t + 0.45, 0.7 * v, 0.9);
      bell(ctx, out, t + 0.6, n('D3'), 0.9 * v, 4);
      break;
    case 'wrath':
      whoosh(ctx, out, t, 1.3, v);
      thud(ctx, out, t + 0.35, 0.8 * v, 0.8);
      rumble(ctx, out, t + 0.35, 0.7, 0.4 * v, 1800);
      break;
    case 'hero':
      // Fanfară scurtă: Re – Re – La, apoi Re sus, ținut.
      horn(ctx, out, t, n('D4'), 0.12, 0.8 * v, 1.4);
      horn(ctx, out, t + 0.14, n('D4'), 0.12, 0.8 * v, 1.4);
      horn(ctx, out, t + 0.28, n('A4'), 0.2, 0.9 * v, 1.4);
      horn(ctx, out, t + 0.5, n('D5'), 0.65, v, 1.4);
      frameDrum(ctx, out, t + 0.5, 0.6 * v);
      break;
    case 'heroDied':
      horn(ctx, out, t, n('A3'), 0.35, 0.8 * v, 0.6);
      horn(ctx, out, t + 0.38, n('F3'), 0.35, 0.75 * v, 0.5);
      horn(ctx, out, t + 0.76, n('D3'), 1.0, 0.7 * v, 0.4);
      frameDrum(ctx, out, t + 0.76, 0.7 * v, 0.8);
      break;
    case 'levelUp':
      ['D5', 'F#5', 'A5', 'D6'].forEach((note, i) => bell(ctx, out, t + i * 0.08, n(note), 1.4 * v, 1.4));
      break;
    case 'coin':
      coin(ctx, out, t, v);
      break;
    case 'reinforcements':
      horn(ctx, out, t, n('D3'), 0.18, 0.7 * v);
      horn(ctx, out, t + 0.2, n('D3'), 0.18, 0.7 * v);
      horn(ctx, out, t + 0.4, n('A3'), 0.5, 0.8 * v);
      drumRoll(ctx, out, t, 0.4, 0.5 * v);
      break;
    case 'monument':
      ['A4', 'D5', 'F5', 'A5'].forEach((note, i) => bell(ctx, out, t + i * 0.32, n(note), 1.5 * v, 3));
      break;
    case 'formations':
      drumRoll(ctx, out, t, 1.1, 0.9 * v);
      horn(ctx, out, t + 1.15, n('D3'), 0.25, 0.8 * v);
      horn(ctx, out, t + 1.42, n('A3'), 0.25, 0.8 * v);
      horn(ctx, out, t + 1.69, n('D4'), 0.8, 0.9 * v);
      break;
    case 'victory': {
      // Fanfara victoriei, în Re major (singurul loc unde muzica iese din modul doric).
      const notes: [string, number, number][] = [
        ['D4', 0, 0.16],
        ['F#4', 0.18, 0.16],
        ['A4', 0.36, 0.16],
        ['D5', 0.54, 0.5],
        ['A4', 1.1, 0.16],
        ['D5', 1.28, 1.3],
      ];
      for (const [note, at, dur] of notes) {
        horn(ctx, out, t + at, n(note), dur, v, 1.5);
        horn(ctx, out, t + at, n(note) - 12, dur, 0.6 * v, 1);
      }
      drumRoll(ctx, out, t + 0.54, 0.5, 0.7 * v);
      frameDrum(ctx, out, t + 1.28, v);
      bell(ctx, out, t + 1.28, n('D5'), 0.6 * v, 4);
      break;
    }
    case 'defeat': {
      const notes: [string, number, number][] = [
        ['D4', 0, 0.6],
        ['C4', 0.65, 0.6],
        ['A3', 1.3, 0.6],
        ['D3', 1.95, 1.6],
      ];
      for (const [note, at, dur] of notes) horn(ctx, out, t + 0.3 + at, n(note), dur, 0.8 * v, 0.5);
      frameDrum(ctx, out, t + 0.3, 0.8 * v, 0.7);
      frameDrum(ctx, out, t + 2.25, 0.9 * v, 0.6);
      break;
    }
  }
}
