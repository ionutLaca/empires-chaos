/**
 * Muzica de fundal: o melodie medievală originală, în modul doric pe Re (D dorian: D E F G A B C), măsura 6/8.
 * Aici sunt doar notele (date simple, fără sunet), ca testele să poată verifica partitura fără browser.
 * Instrumentele și redarea sunt în music.ts.
 */

/** Durata unei optimi, în secunde (o măsură de 6/8 are 6 optimi, deci ~1,3 s). */
export const EIGHTH = 0.22;
/** Câte optimi are o măsură de 6/8. */
export const BAR_EIGHTHS = 6;

/** O notă: înălțimea (MIDI, null = pauză) și durata în optimi. */
export interface Note {
  midi: number | null;
  eighths: number;
}

/** Acordurile pe care le arpegiază lăuta: tonica și tipul (minor / major). */
export type Chord = 'Dm' | 'Am' | 'F' | 'G' | 'C' | 'Em';

export interface Section {
  /** Măsurile melodiei, scrise ca „D4:3 F4 E4 D4” (nota:durata în optimi; fără durată = o optime; „r” = pauză). */
  melody: string[];
  /** Un acord pe măsură. */
  chords: Chord[];
}

/** Prima parte: tema, care pornește din Re și urcă spre Si (nota care dă culoarea dorică). */
export const PART_A: Section = {
  melody: [
    'D4:3 F4 E4 D4',
    'A4:2 G4 F4:2 E4',
    'F4:2 G4 A4:2 C5',
    'B4:3 A4:3',
    'D5:2 C5 A4:2 G4',
    'F4:2 E4 D4:2 C4',
    'D4:2 F4 E4:2 C4',
    'D4:6',
  ],
  chords: ['Dm', 'Am', 'F', 'G', 'Dm', 'C', 'Dm', 'Dm'],
};

/** A doua parte: mai sus, ca un răspuns, și înapoi spre Re. */
export const PART_B: Section = {
  melody: [
    'A4:3 C5:2 D5',
    'E5:2 D5 C5:2 A4',
    'G4:2 A4 C5:2 A4',
    'G4:3 E4:3',
    'F4:2 G4 A4:2 D5',
    'C5:2 A4 G4:2 E4',
    'F4:2 E4 D4:2 E4',
    'D4:6',
  ],
  chords: ['Am', 'Am', 'C', 'Em', 'F', 'Am', 'Dm', 'Dm'],
};

/** Cine cântă melodia într-o trecere: flautul, lăuta (o octavă mai sus) sau nimeni (doar acordurile). */
export type Lead = 'flute' | 'lute' | 'none';

/** Ordinea în care se cântă părțile; după ultima, se reia de la început. */
export const ARRANGEMENT: { section: Section; lead: Lead }[] = [
  { section: PART_A, lead: 'none' },
  { section: PART_A, lead: 'flute' },
  { section: PART_B, lead: 'flute' },
  { section: PART_A, lead: 'lute' },
  { section: PART_B, lead: 'lute' },
  { section: PART_A, lead: 'flute' },
];

const NOTE_INDEX: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** „A4” → 69 (MIDI); acceptă și diezi / bemoli („F#4”, „Bb3”). */
export function noteToMidi(name: string): number {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`Notă greșită: ${name}`);
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return 12 * (Number(m[3]) + 1) + NOTE_INDEX[m[1]] + acc;
}

/** Frecvența (Hz) unei note MIDI. */
export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Citește o măsură scrisă ca text („D4:3 F4 E4 D4”). */
export function parseBar(bar: string): Note[] {
  return bar
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const [name, dur] = tok.split(':');
      return { midi: name === 'r' ? null : noteToMidi(name), eighths: dur ? Number(dur) : 1 };
    });
}

/** Notele acordului, de jos în sus: tonica, terța, cvinta (în octava a 3-a, pentru lăută). */
export function chordNotes(chord: Chord): [number, number, number] {
  const root = noteToMidi(`${chord[0]}3`);
  const minor = chord.endsWith('m');
  return [root, root + (minor ? 3 : 4), root + 7];
}

/**
 * Arpegiul lăutei într-o măsură de 6/8, pe optimi: tonica, cvinta, octava, terța de sus, octava, cvinta.
 * Întoarce câte o notă MIDI pentru fiecare optime.
 */
export function arpeggio(chord: Chord): number[] {
  const [root, third, fifth] = chordNotes(chord);
  return [root, fifth, root + 12, third + 12, root + 12, fifth];
}

/** Câte secunde durează toată bucata, până se reia. */
export function loopSeconds(): number {
  return ARRANGEMENT.reduce((s, p) => s + p.section.melody.length * BAR_EIGHTHS * EIGHTH, 0);
}
