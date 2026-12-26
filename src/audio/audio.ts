import type { SimEvent } from '../game/sim';
import { MusicPlayer } from './music';
import { MIN_GAP, playSound, soundsFor, type SoundId } from './sfx';
import { hallImpulse } from './synth';

/** Volumele alese de jucător (0..1), păstrate în browser între vizite. */
export interface AudioSettings {
  music: number;
  sfx: number;
  /** Tot sunetul oprit (tasta M), fără să piardă volumele alese. */
  muted: boolean;
}

const STORAGE_KEY = 'ec-audio';
const DEFAULTS: AudioSettings = { music: 0.5, sfx: 0.8, muted: false };
/** Cât de mult coboară muzica (și pentru cât timp) cât se aude fanfara de final. */
const DUCK = { level: 0.15, seconds: 6 };

function loadSettings(): AudioSettings {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<AudioSettings>;
    const vol = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : d);
    return { music: vol(s.music, DEFAULTS.music), sfx: vol(s.sfx, DEFAULTS.sfx), muted: s.muted === true };
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * Tot sunetul jocului: muzica de fundal și efectele de la evenimentele meciului.
 * Browserele pornesc sunetul doar după un gest al jucătorului (click, atingere, tastă), așa că AudioContext-ul
 * se creează la primul gest. Totul e sintetizat (synth.ts), deci nu se descarcă niciun fișier.
 */
export class AudioEngine {
  readonly settings = loadSettings();
  private ctx: AudioContext | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private master: GainNode | null = null;
  private music: MusicPlayer | null = null;
  private lastPlayed = new Map<SoundId, number>();
  private battle = false;

  constructor() {
    // Pe telefon, browserele dau voie la sunet abia la ridicarea degetului (touchend / click), nu la atingere.
    const gestures = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
    const unlock = () => {
      this.init();
      if (this.ctx?.state === 'running') for (const g of gestures) window.removeEventListener(g, unlock, true);
    };
    for (const g of gestures) window.addEventListener(g, unlock, true);
    // Cu pagina ascunsă (alt tab, telefon blocat), sunetul se oprește de tot și nu mai consumă baterie.
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) void this.ctx.suspend();
      else void this.ctx.resume();
    });
  }

  /** Muzica de meci (cu tobe) sau de meniu. */
  setBattle(on: boolean): void {
    this.battle = on;
    if (this.music) this.music.battle = on;
  }

  /** Pornește sunetele evenimentelor noi din meci. */
  onEvents(events: SimEvent[], localSlot: number): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    for (const e of events) {
      for (const cue of soundsFor(e, localSlot)) this.play(cue.id, cue.gain);
    }
  }

  /** Cântă un efect (și din panoul de debug). */
  play(id: SoundId, gain = 1): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus || ctx.state !== 'running' || this.settings.muted || this.settings.sfx <= 0) return;
    const now = ctx.currentTime;
    if (now - (this.lastPlayed.get(id) ?? -Infinity) < MIN_GAP[id]) return;
    this.lastPlayed.set(id, now);
    playSound(ctx, this.sfxBus, id, now + 0.02, gain);
    if (id === 'victory' || id === 'defeat') this.duck();
  }

  update(patch: Partial<AudioSettings>): void {
    Object.assign(this.settings, patch);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Fără localStorage (navigare privată pe unele browsere): setările țin doar până închizi pagina.
    }
    this.applyVolumes();
  }

  toggleMute(): void {
    this.update({ muted: !this.settings.muted });
  }

  private init(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && !document.hidden) void this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx({ latencyHint: 'playback' });
    this.ctx = ctx;

    // Volum general → compresor (ca multe sunete deodată să nu „crape”) → difuzoare.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    // Sunetele sunt făcute cu rezervă de volum; compresorul de mai jos prinde vârfurile.
    this.master.gain.value = 1.8;
    this.master.connect(comp).connect(ctx.destination);

    // Ecoul de sală de piatră, comun muzicii și efectelor.
    const reverb = ctx.createConvolver();
    reverb.buffer = hallImpulse(ctx);
    const wet = ctx.createGain();
    wet.gain.value = 0.32;
    reverb.connect(wet).connect(this.master);

    this.musicBus = ctx.createGain();
    this.sfxBus = ctx.createGain();
    for (const bus of [this.musicBus, this.sfxBus]) {
      bus.connect(this.master);
      bus.connect(reverb);
    }
    this.music = new MusicPlayer(ctx, this.musicBus);
    this.music.battle = this.battle;
    this.applyVolumes();
    if (ctx.state === 'suspended') void ctx.resume();
  }

  private applyVolumes(): void {
    if (!this.ctx || !this.musicBus || !this.sfxBus || !this.music) return;
    const { music, sfx, muted } = this.settings;
    const t = this.ctx.currentTime;
    // Anulează revenirea programată după fanfară (duck), ca să nu sară înapoi la volumul de dinainte.
    this.musicBus.gain.cancelScheduledValues(t);
    // Volumul urmează urechea (pătratul sliderului), nu liniar: la jumătate pe slider sună pe jumătate de tare.
    this.musicBus.gain.setTargetAtTime(muted ? 0 : music * music * 0.9, t, 0.08);
    this.sfxBus.gain.setTargetAtTime(muted ? 0 : sfx * sfx, t, 0.03);
    // Fără muzică, nu programăm deloc note (economisim procesor pe telefon).
    if (muted || music <= 0) this.music.stop();
    else this.music.start();
  }

  /** Coboară muzica cât se aude fanfara de final, apoi o readuce. */
  private duck(): void {
    if (!this.ctx || !this.musicBus || this.settings.muted) return;
    const t = this.ctx.currentTime;
    const full = this.settings.music * this.settings.music * 0.9;
    const g = this.musicBus.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(full * DUCK.level, t, 0.15);
    g.setTargetAtTime(full, t + DUCK.seconds, 1.2);
  }
}
