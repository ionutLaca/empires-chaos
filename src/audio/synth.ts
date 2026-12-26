import { midiToHz } from './score';

/**
 * Instrumentele, făcute din oscilatoare și zgomot cu Web Audio: nu se descarcă niciun fișier de sunet
 * (contează pentru traficul serverului și pentru jocul offline).
 * Fiecare funcție programează un sunet la momentul `t` (timpul AudioContext-ului) și îl trimite în `out`.
 */

/** Zgomot alb, refolosit de toate sunetele (o secundă, în buclă). */
const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let buf = noiseCache.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, buf);
  }
  return buf;
}

function noise(ctx: BaseAudioContext, t: number, dur: number): AudioBufferSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  src.loop = true;
  src.start(t, Math.random() * 0.5);
  src.stop(t + dur + 0.05);
  return src;
}

/** Un nod de volum cu anvelopă: urcă în `attack` secunde la `peak`, apoi se stinge exponențial în `decay`. */
function envelope(ctx: BaseAudioContext, t: number, peak: number, attack: number, decay: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, freq: number, q = 0.7): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

// ------------------------------------------------------------------ lăuta (coardă ciupită)

/**
 * Coarda ciupită (algoritmul Karplus-Strong): un impuls de zgomot trece printr-o întârziere cât perioada notei
 * și se netezește la fiecare trecere, ca o coardă care vibrează și se stinge. Calculăm sunetul o singură dată
 * pe notă și îl păstrăm.
 */
const pluckCache = new WeakMap<BaseAudioContext, Map<number, AudioBuffer>>();
function pluckBuffer(ctx: BaseAudioContext, midi: number): AudioBuffer {
  let byNote = pluckCache.get(ctx);
  if (!byNote) pluckCache.set(ctx, (byNote = new Map()));
  let buf = byNote.get(midi);
  if (buf) return buf;
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 2.2);
  buf = ctx.createBuffer(1, len, sr);
  const out = buf.getChannelData(0);
  const period = sr / midiToHz(midi);
  const n = Math.max(2, Math.round(period));
  const ring = new Float32Array(n);
  // Impulsul inițial: zgomot deja netezit, ca atacul să sune a deget, nu a pană de metal.
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const r = Math.random() * 2 - 1;
    prev = prev * 0.5 + r * 0.5;
    ring[i] = prev;
  }
  // Notele joase țin mai mult, cele înalte se sting mai repede (ca la o lăută adevărată).
  const decay = 0.9965 - (midi - 48) * 0.00012;
  let idx = 0;
  for (let i = 0; i < len; i++) {
    const next = (idx + 1) % n;
    const v = (ring[idx] + ring[next]) * 0.5 * decay;
    out[i] = ring[idx];
    ring[idx] = v;
    idx = next;
  }
  byNote.set(midi, buf);
  return buf;
}

export function pluck(ctx: BaseAudioContext, out: AudioNode, t: number, midi: number, vel = 1): void {
  const src = ctx.createBufferSource();
  src.buffer = pluckBuffer(ctx, midi);
  const lp = filter(ctx, 'lowpass', 2600 + vel * 1200);
  const g = ctx.createGain();
  g.gain.value = 0.55 * vel;
  src.connect(lp).connect(g).connect(out);
  src.start(t);
  src.stop(t + 2.2);
}

// ------------------------------------------------------------------ flautul (fluier, flaut de lemn)

export function flute(ctx: BaseAudioContext, out: AudioNode, t: number, midi: number, dur: number, vel = 1): void {
  const f = midiToHz(midi);
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.value = f;
  const osc2 = ctx.createOscillator();
  osc2.type = 'sine';
  osc2.frequency.value = f * 2;
  const o2g = ctx.createGain();
  o2g.gain.value = 0.12;
  // Vibrato care pornește după atac, ca la un om care suflă.
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5.2;
  const lfoG = ctx.createGain();
  lfoG.gain.setValueAtTime(0, t);
  lfoG.gain.linearRampToValueAtTime(f * 0.006, t + Math.min(0.35, dur));
  lfo.connect(lfoG).connect(osc.frequency);
  lfoG.connect(osc2.frequency);

  const g = ctx.createGain();
  const peak = 0.26 * vel;
  const end = t + dur;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.05);
  g.gain.setValueAtTime(peak * 0.85, Math.max(t + 0.06, end - 0.07));
  g.gain.exponentialRampToValueAtTime(0.0001, end + 0.06);
  const lp = filter(ctx, 'lowpass', 3200);
  osc.connect(lp);
  osc2.connect(o2g).connect(lp);
  lp.connect(g).connect(out);

  // Suflul de la începutul notei.
  const breath = noise(ctx, t, 0.12);
  const bp = filter(ctx, 'bandpass', f * 2, 1.5);
  breath.connect(bp).connect(envelope(ctx, t, 0.05 * vel, 0.02, 0.1)).connect(out);

  for (const o of [osc, osc2, lfo]) {
    o.start(t);
    o.stop(end + 0.1);
  }
}

// ------------------------------------------------------------------ bâzâitul (ca la o cimpoi sau o lyră cu roată)

export interface Drone {
  stop(t: number): void;
}

export function drone(ctx: BaseAudioContext, out: AudioNode, t: number, midis: number[], level = 0.035): Drone {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(level, t + 3);
  const lp = filter(ctx, 'lowpass', 520);
  lp.connect(g).connect(out);
  const oscs: OscillatorNode[] = [];
  for (const m of midis) {
    for (const detune of [-4, 4]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = midiToHz(m);
      o.detune.value = detune;
      o.connect(lp);
      o.start(t);
      oscs.push(o);
    }
  }
  // O respirație lentă a volumului, ca să nu sune ca un ton de telefon.
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.13;
  const lfoG = ctx.createGain();
  lfoG.gain.value = 120;
  lfo.connect(lfoG).connect(lp.frequency);
  lfo.start(t);
  oscs.push(lfo);
  return {
    stop(at: number) {
      g.gain.cancelScheduledValues(at);
      g.gain.setValueAtTime(g.gain.value || level, at);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 1.5);
      for (const o of oscs) o.stop(at + 1.6);
    },
  };
}

// ------------------------------------------------------------------ tobe

/** Toba de mână (bodhrán): o bătaie joasă care coboară repede în ton. */
export function frameDrum(ctx: BaseAudioContext, out: AudioNode, t: number, vel = 1, pitch = 1): void {
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(120 * pitch, t);
  o.frequency.exponentialRampToValueAtTime(55 * pitch, t + 0.18);
  o.connect(envelope(ctx, t, 0.5 * vel, 0.004, 0.35)).connect(out);
  o.start(t);
  o.stop(t + 0.45);
  const n = noise(ctx, t, 0.08);
  n.connect(filter(ctx, 'lowpass', 900)).connect(envelope(ctx, t, 0.18 * vel, 0.002, 0.07)).connect(out);
}

/** Zăngănitul unei tamburine. */
export function shaker(ctx: BaseAudioContext, out: AudioNode, t: number, vel = 1): void {
  const n = noise(ctx, t, 0.12);
  n.connect(filter(ctx, 'bandpass', 7000, 1.2)).connect(envelope(ctx, t, 0.05 * vel, 0.003, 0.08)).connect(out);
}

/** Un vârtej de tobe care crește (de exemplu înaintea evenimentului formațiilor). */
export function drumRoll(ctx: BaseAudioContext, out: AudioNode, t: number, dur: number, vel = 1): void {
  const hits = Math.floor(dur / 0.055);
  for (let i = 0; i < hits; i++) {
    const k = i / hits;
    frameDrum(ctx, out, t + i * 0.055, vel * (0.25 + 0.6 * k), 1.4);
  }
  frameDrum(ctx, out, t + hits * 0.055, vel * 1.2, 0.9);
}

// ------------------------------------------------------------------ alămuri (corn de vânătoare, trompetă)

/** O notă de corn: două oscilatoare dinte-de-fierăstrău, cu un filtru care se deschide la atac, ca suflul în alamă. */
export function horn(ctx: BaseAudioContext, out: AudioNode, t: number, midi: number, dur: number, vel = 1, bright = 1): void {
  const f = midiToHz(midi);
  const lp = filter(ctx, 'lowpass', 300, 1.2);
  lp.frequency.setValueAtTime(300, t);
  lp.frequency.linearRampToValueAtTime(900 + 1400 * bright * vel, t + 0.08);
  lp.frequency.exponentialRampToValueAtTime(600 + 500 * bright, t + dur);
  const g = ctx.createGain();
  const peak = 0.16 * vel;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.05);
  g.gain.setValueAtTime(peak * 0.8, t + Math.max(0.06, dur - 0.1));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.15);
  lp.connect(g).connect(out);
  for (const det of [-6, 5]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f * 0.985, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
    o.detune.value = det;
    o.connect(lp);
    o.start(t);
    o.stop(t + dur + 0.2);
  }
}

// ------------------------------------------------------------------ clopote

/** Un clopot: parțiale nearmonice care se sting fiecare în ritmul ei (cele înalte mai repede). */
export function bell(ctx: BaseAudioContext, out: AudioNode, t: number, midi: number, vel = 1, length = 3): void {
  const f = midiToHz(midi);
  const partials: [number, number][] = [
    [0.5, 0.5],
    [1, 1],
    [1.19, 0.45],
    [1.56, 0.35],
    [2, 0.4],
    [2.74, 0.25],
    [3.76, 0.15],
  ];
  for (const [ratio, amp] of partials) {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = f * ratio;
    const dur = length / Math.sqrt(ratio + 0.5);
    o.connect(envelope(ctx, t, 0.07 * amp * vel, 0.004, dur)).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}

// ------------------------------------------------------------------ zgomote: piatră, foc, prăbușiri

/** O lovitură joasă și surdă (ceva greu care cade). */
export function thud(ctx: BaseAudioContext, out: AudioNode, t: number, vel = 1, length = 0.6): void {
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(90, t);
  o.frequency.exponentialRampToValueAtTime(32, t + length);
  o.connect(envelope(ctx, t, 0.7 * vel, 0.006, length)).connect(out);
  o.start(t);
  o.stop(t + length + 0.1);
}

/** Un vuiet de pietre care se prăbușesc: zgomot jos care se stinge, cu bucăți mici de piatră care se rostogolesc. */
export function rumble(ctx: BaseAudioContext, out: AudioNode, t: number, dur: number, vel = 1, cutoff = 700): void {
  const n = noise(ctx, t, dur);
  const lp = filter(ctx, 'lowpass', cutoff);
  lp.frequency.setValueAtTime(cutoff, t);
  lp.frequency.exponentialRampToValueAtTime(cutoff * 0.25, t + dur);
  n.connect(lp).connect(envelope(ctx, t, 0.5 * vel, 0.02, dur)).connect(out);
  const pebbles = Math.round(dur * 14);
  for (let i = 0; i < pebbles; i++) {
    const at = t + Math.random() * dur * 0.8;
    const p = noise(ctx, at, 0.05);
    p.connect(filter(ctx, 'bandpass', 900 + Math.random() * 2200, 4))
      .connect(envelope(ctx, at, 0.25 * vel * Math.random(), 0.002, 0.04 + Math.random() * 0.05))
      .connect(out);
  }
}

/** Un val de foc: zgomot al cărui filtru urcă și apoi coboară, ca o flacără care se aprinde și trece. */
export function whoosh(ctx: BaseAudioContext, out: AudioNode, t: number, dur: number, vel = 1): void {
  const n = noise(ctx, t, dur);
  const bp = filter(ctx, 'bandpass', 300, 0.9);
  bp.frequency.setValueAtTime(250, t);
  bp.frequency.exponentialRampToValueAtTime(2600, t + dur * 0.35);
  bp.frequency.exponentialRampToValueAtTime(220, t + dur);
  n.connect(bp).connect(envelope(ctx, t, 0.6 * vel, dur * 0.3, dur * 0.7)).connect(out);
}

/** Un „ding” scurt de monedă. */
export function coin(ctx: BaseAudioContext, out: AudioNode, t: number, vel = 1): void {
  for (const [f, at] of [
    [1975, 0],
    [2637, 0.07],
  ] as const) {
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = f;
    o.connect(filter(ctx, 'lowpass', 5000)).connect(envelope(ctx, t + at, 0.14 * vel, 0.003, 0.25)).connect(out);
    o.start(t + at);
    o.stop(t + at + 0.3);
  }
}

/**
 * Ecoul unei săli de piatră: un răspuns la impuls făcut din zgomot care se stinge, folosit de reverb
 * (ConvolverNode). Îl generăm, nu îl descărcăm.
 */
export function hallImpulse(ctx: BaseAudioContext, seconds = 2.4): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const k = i / len;
      d[i] = (Math.random() * 2 - 1) * (1 - k) ** 3.2;
    }
  }
  return buf;
}
