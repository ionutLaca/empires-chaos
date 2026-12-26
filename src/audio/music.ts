import { ARRANGEMENT, BAR_EIGHTHS, EIGHTH, arpeggio, noteToMidi, parseBar } from './score';
import { drone, flute, frameDrum, pluck, shaker, type Drone } from './synth';

/** Cât de departe în viitor programăm notele (secunde) și cât de des verificăm. */
const LOOKAHEAD = 0.4;
const TICK_MS = 100;

/**
 * Cântă partitura din score.ts în buclă. Notele se programează puțin înainte, pe ceasul AudioContext-ului
 * (precis la milisecundă), nu cu setTimeout (care întârzie când pagina e ocupată).
 * `battle`: în meci intră și tobele; în meniu, doar lăuta, flautul și bâzâitul.
 */
export class MusicPlayer {
  private timer: number | undefined;
  private drone: Drone | null = null;
  /** Unde suntem în partitură: trecerea (în ARRANGEMENT), măsura și momentul la care începe măsura următoare. */
  private part = 0;
  private bar = 0;
  private nextBarAt = 0;
  battle = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly out: AudioNode,
  ) {}

  get playing(): boolean {
    return this.timer !== undefined;
  }

  start(): void {
    if (this.playing) return;
    const t = this.ctx.currentTime + 0.1;
    this.part = 0;
    this.bar = 0;
    this.nextBarAt = t + 1.2;
    this.drone = drone(this.ctx, this.out, t, [noteToMidi('D2'), noteToMidi('A2')]);
    this.timer = window.setInterval(() => this.schedule(), TICK_MS);
    this.schedule();
  }

  stop(): void {
    if (!this.playing) return;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.drone?.stop(this.ctx.currentTime);
    this.drone = null;
  }

  private schedule(): void {
    // După o pauză lungă (tab în fundal), nu încercăm să recuperăm măsurile pierdute.
    if (this.nextBarAt < this.ctx.currentTime) this.nextBarAt = this.ctx.currentTime + 0.05;
    while (this.nextBarAt < this.ctx.currentTime + LOOKAHEAD) {
      this.playBar(this.nextBarAt);
      this.nextBarAt += BAR_EIGHTHS * EIGHTH;
      this.bar++;
      if (this.bar >= ARRANGEMENT[this.part].section.melody.length) {
        this.bar = 0;
        this.part = (this.part + 1) % ARRANGEMENT.length;
      }
    }
  }

  private playBar(t: number): void {
    const { section, lead } = ARRANGEMENT[this.part];
    const { ctx, out } = this;
    // Un pic de „mână de om”: notele nu cad exact pe milisecundă și nu sunt toate la fel de tari.
    const human = () => (Math.random() - 0.5) * 0.016;
    const lastBar = this.bar === section.melody.length - 1;

    // Lăuta: arpegiul acordului (mai încet când cântă ea și melodia).
    const arp = arpeggio(section.chords[this.bar]);
    arp.forEach((m, i) => {
      const accent = i === 0 || i === 3 ? 1 : 0.7;
      const vel = (lead === 'lute' ? 0.4 : 0.55) * accent * (0.9 + Math.random() * 0.2);
      // În ultima măsură a unei părți, doar acordul de la început, lăsat să sune.
      if (lastBar && i > 0) return;
      pluck(ctx, out, t + i * EIGHTH + human(), m, vel);
    });

    // Melodia.
    if (lead !== 'none') {
      let at = t;
      for (const n of parseBar(section.melody[this.bar])) {
        const dur = n.eighths * EIGHTH;
        if (n.midi !== null) {
          if (lead === 'flute') flute(ctx, out, at + human(), n.midi + 12, dur * 0.95, 0.9);
          else pluck(ctx, out, at + human(), n.midi + 12, 0.75);
        }
        at += dur;
      }
    }

    // Tobele, doar în meci: bătaie grea pe 1, mai ușoară pe 4, tamburina pe 3 și 6.
    if (this.battle) {
      frameDrum(ctx, out, t + human(), 0.8);
      frameDrum(ctx, out, t + 3 * EIGHTH + human(), 0.45);
      if (!lastBar) {
        frameDrum(ctx, out, t + 5 * EIGHTH + human(), 0.25, 1.2);
        shaker(ctx, out, t + 2 * EIGHTH + human(), 0.8);
        shaker(ctx, out, t + 5 * EIGHTH + human(), 0.6);
      }
    }
  }
}
