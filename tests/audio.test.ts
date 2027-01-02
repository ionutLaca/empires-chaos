import { describe, expect, it } from 'vitest';
import { ARRANGEMENT, BAR_EIGHTHS, PART_A, PART_B, arpeggio, chordNotes, loopSeconds, noteToMidi, parseBar } from '../src/audio/score';
import { MIN_GAP, SOUND_IDS, soundsFor } from '../src/audio/sfx';
import { Simulation } from '../src/game/sim';

describe('muzica: partitura', () => {
  it('fiecare măsură are exact 6 optimi (6/8), în ambele părți', () => {
    for (const part of [PART_A, PART_B]) {
      expect(part.melody.length).toBe(part.chords.length);
      for (const bar of part.melody) {
        const eighths = parseBar(bar).reduce((s, n) => s + n.eighths, 0);
        expect(eighths, bar).toBe(BAR_EIGHTHS);
      }
    }
  });

  it('melodia rămâne în modul doric pe Re (fără diezi și bemoli)', () => {
    const dorian = new Set([0, 2, 4, 5, 7, 9, 11]); // C D E F G A B
    for (const { section } of ARRANGEMENT) {
      for (const bar of section.melody) {
        for (const n of parseBar(bar)) if (n.midi !== null) expect(dorian.has(n.midi % 12), bar).toBe(true);
      }
    }
  });

  it('note și acorduri: A4 = 69, Re minor = Re Fa La, arpegiul are 6 note', () => {
    expect(noteToMidi('A4')).toBe(69);
    expect(noteToMidi('F#4')).toBe(66);
    expect(chordNotes('Dm')).toEqual([50, 53, 57]);
    expect(chordNotes('G')).toEqual([55, 59, 62]);
    expect(arpeggio('Am')).toHaveLength(BAR_EIGHTHS);
  });

  it('bucata durează aproape un minut înainte să se reia', () => {
    expect(loopSeconds()).toBeGreaterThan(45);
    expect(loopSeconds()).toBeLessThan(90);
  });
});

describe('efecte sonore: ce eveniment ce sunet pornește', () => {
  const ME = 2;

  it('fiecare sunet are o pauză minimă între două porniri', () => {
    for (const id of SOUND_IDS) expect(MIN_GAP[id]).toBeGreaterThan(0);
  });

  it('turnul tău sau dărâmat de tine se aude tare, cel dintre alții mai încet', () => {
    expect(soundsFor({ type: 'towerDestroyed', slot: ME, lane: 1, by: 0 }, ME)[0].gain).toBe(1);
    expect(soundsFor({ type: 'towerDestroyed', slot: 1, lane: 3, by: ME }, ME)[0].gain).toBe(1);
    expect(soundsFor({ type: 'towerDestroyed', slot: 1, lane: 3, by: 3 }, ME)[0].gain).toBeLessThan(1);
    // Baraca se aude la fel când cade; reclădirea, ca o cumpărătură (doar pentru tine).
    expect(soundsFor({ type: 'barracksDestroyed', slot: ME, lane: 0, by: 0 }, ME)).toEqual([{ id: 'tower', gain: 1 }]);
    // Banii se aud când plătești reclădirea, iar când e gata, un semn că baraca e din nou în picioare.
    expect(soundsFor({ type: 'rebuildStarted', slot: ME, lane: 0 }, ME)).toEqual([{ id: 'coin', gain: 1 }]);
    expect(soundsFor({ type: 'barracksRebuilt', slot: ME, lane: 0 }, ME)).toEqual([{ id: 'levelUp', gain: 1 }]);
    for (const type of ['rebuildStarted', 'barracksRebuilt'] as const) expect(soundsFor({ type, slot: 1, lane: 0 }, ME)).toEqual([]);
  });

  it('castelul tău căzut: prăbușire și înfrângere; la final, fanfara doar pentru câștigător', () => {
    expect(soundsFor({ type: 'castleDestroyed', slot: ME, by: 0 }, ME).map((c) => c.id)).toEqual(['castle', 'defeat']);
    expect(soundsFor({ type: 'castleDestroyed', slot: 1, by: 0 }, ME).map((c) => c.id)).toEqual(['castle']);
    expect(soundsFor({ type: 'gameOver', winner: ME }, ME).map((c) => c.id)).toEqual(['victory']);
    expect(soundsFor({ type: 'gameOver', winner: 0 }, ME)).toEqual([]);
    // Spectatorul aude fanfara oricui câștigă.
    expect(soundsFor({ type: 'gameOver', winner: 0 }, -1).map((c) => c.id)).toEqual(['victory']);
  });

  it('cumpărăturile și nivelele se aud doar pentru tine', () => {
    expect(soundsFor({ type: 'upgrade', slot: ME, id: 'attack', level: 1 }, ME).map((c) => c.id)).toEqual(['coin']);
    expect(soundsFor({ type: 'upgrade', slot: ME, id: 'tier', level: 1 }, ME).map((c) => c.id)).toEqual(['levelUp']);
    expect(soundsFor({ type: 'upgrade', slot: 0, id: 'attack', level: 1 }, ME)).toEqual([]);
    expect(soundsFor({ type: 'heroLevel', slot: 0, hero: 0, level: 5 }, ME)).toEqual([]);
    expect(soundsFor({ type: 'reinforcements', slot: 0 }, ME)).toEqual([]);
  });

  it('abilitățile eroilor nu au sunet (ar fi prea dese)', () => {
    expect(soundsFor({ type: 'heroAbility', slot: ME, hero: 1, ability: 0, x: 0, y: 0 }, ME)).toEqual([]);
  });
});

describe('panoul de debug: comenzile din simulare', () => {
  const sim = () => new Simulation({ civs: ['romani', 'vikingi', 'egipteni', 'daci'], humanSlot: 2, seed: 7, formationEvent: 'off' });

  it('debugDestroy dărâmă un turn cu aur și eveniment, iar castelul elimină jucătorul', () => {
    const s = sim();
    const gold = s.players[2].gold;
    s.debugDestroy(s.players[0].towers[0], 2);
    expect(s.players[0].towers[0].alive).toBe(false);
    expect(s.players[2].gold).toBeGreaterThan(gold);
    s.debugDestroy(s.players[0].castle, 2);
    expect(s.players[0].eliminatedAt).not.toBeNull();
    expect(s.takeEvents().map((e) => e.type)).toEqual(['towerDestroyed', 'castleDestroyed']);
  });

  it('debugFormations deschide evenimentul formațiilor, debugHeroLevel crește nivelul eroului', () => {
    const s = sim();
    s.debugFormations();
    expect(s.formationChoice).not.toBeNull();
    s.debugHeroLevel(2, 0);
    expect(s.players[2].heroes[0].level).toBe(2);
  });
});
