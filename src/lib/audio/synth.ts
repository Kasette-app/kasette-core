/**
 * Procedural music generator, the fallback when a track's audio file is
 * missing (`npm run audio:fetch` not run, file unreachable).
 *
 * Every track has a seed and a style; this module renders it into PCM
 * samples (deterministic: same seed, same music) that the player plays from a
 * WAV blob, so play/pause/seek/volume behave like with a real file. In
 * production the audio comes from IPFS/Arweave by CID and this module goes away.
 *
 * Rendering is event-based (each note writes only its own samples) and runs
 * in small slices (`renderTrackAsync`), so preparing a 4-minute track
 * (≈0.5–1 s of CPU) does not freeze the interface.
 */
import type { SynthStyle } from "@/types/catalog";

export const SAMPLE_RATE = 22050;

export type SynthSpec = { seed: number; style: SynthStyle; bpm: number; duration: number };

type Wave = "sine" | "saw" | "square" | "tri";

type Note = {
  start: number;
  dur: number;
  freq: number;
  amp: number;
  wave: Wave;
  attack?: number;
  release?: number;
  /** Exponential decay time constant (s). Without it the note sustains. */
  decay?: number;
  /** One-pole low-pass coefficient, 0..1 (1 = open). */
  cutoff?: number;
  /** Second detuned oscillator, in cents. */
  detune?: number;
};

const TABLE_SIZE = 4096;
const SINE = new Float32Array(TABLE_SIZE).map((_, i) => Math.sin((2 * Math.PI * i) / TABLE_SIZE));

function mulberry32(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INV_SR = 1 / SAMPLE_RATE;

/** Fast soft clipper (Padé approximation of tanh, clamped). */
const softClip = (x: number) => (x > 3 ? 1 : x < -3 ? -1 : (x * (27 + x * x)) / (27 + 9 * x * x));

const mtof = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** Oscillators, phase in [0, 1). Resolved once per note, not per sample. */
const OSC: Record<Wave, (phase: number) => number> = {
  sine: (p) => SINE[(p * TABLE_SIZE) | 0]!,
  saw: (p) => 2 * p - 1,
  square: (p) => (p < 0.5 ? 0.7 : -0.7),
  tri: (p) => 4 * Math.abs(p - 0.5) - 1,
};

function addNote(buf: Float32Array, n: Note) {
  const attack = n.attack ?? 0.005;
  const release = n.release ?? 0.05;
  const s0 = Math.floor(n.start * SAMPLE_RATE);
  const len = Math.floor((n.dur + release) * SAMPLE_RATE);
  const inc = n.freq / SAMPLE_RATE;
  const inc2 = n.detune ? inc * 2 ** (n.detune / 1200) : 0;
  const a = n.cutoff ?? 1;
  const decayMul = n.decay ? Math.exp(-1 / (n.decay * SAMPLE_RATE)) : 1;
  const osc = OSC[n.wave];
  let ph = 0;
  let ph2 = 0.37;
  let lp = 0;
  let decayEnv = 1;
  for (let i = 0; i < len; i++) {
    const idx = s0 + i;
    if (idx >= buf.length) break;
    const t = i * INV_SR;
    let env = t < attack ? t / attack : 1;
    if (t > n.dur) env *= 1 - (t - n.dur) / release;
    env *= decayEnv;
    decayEnv *= decayMul;
    if (decayEnv < 1e-4) break;
    let x = osc(ph);
    if (inc2) {
      x = 0.5 * (x + osc(ph2));
      ph2 += inc2;
      if (ph2 >= 1) ph2 -= 1;
    }
    lp += a * (x - lp);
    buf[idx]! += lp * env * n.amp;
    ph += inc;
    if (ph >= 1) ph -= 1;
  }
}

function addKick(buf: Float32Array, start: number, amp: number) {
  const s0 = Math.floor(start * SAMPLE_RATE);
  const len = Math.floor(0.45 * SAMPLE_RATE);
  const pitchMul = Math.exp(-1 / (0.03 * SAMPLE_RATE));
  const ampMul = Math.exp(-1 / (0.13 * SAMPLE_RATE));
  let ph = 0;
  let pitchEnv = 1;
  let env = amp;
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    ph += (45 + 110 * pitchEnv) / SAMPLE_RATE;
    if (ph >= 1) ph -= 1;
    buf[s0 + i]! += SINE[(ph * TABLE_SIZE) | 0]! * env;
    pitchEnv *= pitchMul;
    env *= ampMul;
  }
}

function addNoiseHit(
  buf: Float32Array,
  start: number,
  amp: number,
  decay: number,
  rnd: () => number,
  kind: "hat" | "snare",
) {
  const s0 = Math.floor(start * SAMPLE_RATE);
  const len = Math.floor(decay * 6 * SAMPLE_RATE);
  const ampMul = Math.exp(-1 / (decay * SAMPLE_RATE));
  let env = amp;
  let prev = 0;
  let ph = 0;
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const noise = rnd() * 2 - 1;
    let x: number;
    if (kind === "hat") {
      x = noise - prev; // crude high-pass
      prev = noise;
    } else {
      ph += 190 / SAMPLE_RATE;
      if (ph >= 1) ph -= 1;
      x = 0.6 * noise + 0.5 * SINE[(ph * TABLE_SIZE) | 0]!;
    }
    buf[s0 + i]! += x * env;
    env *= ampMul;
  }
}

type StyleConfig = {
  kick: "four" | "half" | "dub" | "broken" | null;
  hats: "off" | "sixteenths" | "sparse" | "random" | null;
  snare: boolean;
  bass: "offbeat" | "eighths" | "dub" | "long" | null;
  pad: number;
  padWave: Wave;
  arp: { perBeat: 1 | 2 | 4; prob: number; wave: Wave; octave: number; decay: number; amp: number } | null;
  stabs: boolean;
  crush: boolean;
  chordBars: number;
};

const STYLES: Record<SynthStyle, StyleConfig> = {
  ambient: {
    kick: null, hats: null, snare: false, bass: "long", pad: 0.16, padWave: "tri",
    arp: { perBeat: 2, prob: 0.35, wave: "sine", octave: 2, decay: 0.7, amp: 0.12 },
    stabs: false, crush: false, chordBars: 4,
  },
  techno: {
    kick: "four", hats: "off", snare: false, bass: "offbeat", pad: 0.05, padWave: "saw",
    arp: { perBeat: 4, prob: 0.45, wave: "square", octave: 1, decay: 0.07, amp: 0.1 },
    stabs: false, crush: false, chordBars: 2,
  },
  synthwave: {
    kick: "half", hats: "sixteenths", snare: true, bass: "eighths", pad: 0.09, padWave: "saw",
    arp: { perBeat: 4, prob: 1, wave: "saw", octave: 2, decay: 0.14, amp: 0.08 },
    stabs: false, crush: false, chordBars: 2,
  },
  dub: {
    kick: "dub", hats: "sparse", snare: true, bass: "dub", pad: 0.03, padWave: "tri",
    arp: null, stabs: true, crush: false, chordBars: 2,
  },
  glitch: {
    kick: "broken", hats: "random", snare: false, bass: "offbeat", pad: 0.08, padWave: "tri",
    arp: { perBeat: 4, prob: 0.6, wave: "square", octave: 2, decay: 0.05, amp: 0.1 },
    stabs: false, crush: true, chordBars: 2,
  },
};

const PROGRESSIONS = [
  [0, 8, 3, 10],
  [0, 5, 8, 7],
  [0, 3, 8, 10],
  [0, 10, 8, 7],
  [0, 8, 5, 7],
];
const MAJOR_DEGREES = new Set([3, 8, 10]);
const PENTATONIC = [0, 3, 5, 7, 10];

type Section = "intro" | "build" | "main" | "break" | "outro";

/** Renders bar by bar, yielding in between so callers can spread the work. */
function* renderSteps(spec: SynthSpec): Generator<void, Float32Array> {
  const rnd = mulberry32(spec.seed);
  const cfg = STYLES[spec.style];
  const total = Math.floor(spec.duration * SAMPLE_RATE);
  const main = new Float32Array(total);
  const fx = new Float32Array(total); // delay (dub) or bit-crush (glitch) bus

  const beat = 60 / spec.bpm;
  const bar = 4 * beat;
  const step = beat / 4;
  const totalBars = Math.ceil(spec.duration / bar);
  const breakStart = Math.floor(totalBars * 0.5);
  const sectionOf = (b: number): Section =>
    b < 4 ? "intro" : b < 8 ? "build" : b >= totalBars - 6 ? "outro" : b >= breakStart && b < breakStart + 4 ? "break" : "main";

  const root = 40 + Math.floor(rnd() * 9);
  const progression = PROGRESSIONS[Math.floor(rnd() * PROGRESSIONS.length)]!;
  // 16-step melodic pattern (index into the pentatonic scale, -1 = rest).
  const pattern = Array.from({ length: 16 }, () => (rnd() < 0.8 ? Math.floor(rnd() * 8) : -1));
  const kickPattern = Array.from({ length: 16 }, (_, i) => i === 0 || rnd() < 0.22);

  for (let b = 0; b < totalBars; b++) {
    const t0 = b * bar;
    const section = sectionOf(b);
    const drums = section === "main" || (section === "build" && b >= 6);
    const degree = progression[Math.floor(b / cfg.chordBars) % progression.length]!;
    const chordRoot = root + degree;
    const triad = [chordRoot, chordRoot + (MAJOR_DEGREES.has(degree) ? 4 : 3), chordRoot + 7];

    // Pad: one long chord per chord change.
    if (b % cfg.chordBars === 0) {
      for (const m of triad) {
        addNote(main, {
          start: t0, dur: bar * cfg.chordBars - 0.2, freq: mtof(m + 24), amp: cfg.pad,
          wave: cfg.padWave, attack: section === "intro" ? 2 : 0.6, release: 0.8, cutoff: 0.12, detune: 7,
        });
      }
    }

    // Bass.
    if (cfg.bass && section !== "intro" && section !== "break") {
      const f = mtof(chordRoot);
      if (cfg.bass === "long") {
        if (b % cfg.chordBars === 0)
          addNote(main, { start: t0, dur: bar * cfg.chordBars - 0.3, freq: f, amp: 0.2, wave: "sine", attack: 0.8, release: 0.6 });
      } else if (cfg.bass === "dub") {
        for (const at of [0, 1.5, 2.5]) addNote(main, { start: t0 + at * beat, dur: beat * 0.9, freq: f, amp: 0.38, wave: "sine", release: 0.08 });
      } else {
        const offsets = cfg.bass === "offbeat" ? [0.5, 1.5, 2.5, 3.5] : [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
        for (const at of offsets)
          addNote(main, { start: t0 + at * beat, dur: beat * 0.4, freq: f, amp: 0.2, wave: "saw", cutoff: 0.06, release: 0.03 });
      }
    }

    // Drums.
    if (drums) {
      for (let s = 0; s < 16; s++) {
        const t = t0 + s * step;
        const onBeat = s % 4 === 0;
        if (
          (cfg.kick === "four" && onBeat) ||
          (cfg.kick === "half" && (s === 0 || s === 8)) ||
          (cfg.kick === "dub" && s === 8) ||
          (cfg.kick === "broken" && kickPattern[s])
        )
          addKick(main, t, 0.75);
        if (cfg.snare && (cfg.kick === "dub" ? s === 8 : s === 4 || s === 12))
          addNoiseHit(main, t, cfg.kick === "dub" ? 0.12 : 0.22, 0.08, rnd, "snare");
        const hat =
          (cfg.hats === "off" && s % 4 === 2) ||
          (cfg.hats === "sixteenths" && s % 2 === 0) ||
          (cfg.hats === "sparse" && (s === 6 || s === 14)) ||
          (cfg.hats === "random" && rnd() < 0.35);
        if (hat) addNoiseHit(main, t, cfg.hats === "sixteenths" ? 0.05 : 0.09, 0.02, rnd, "hat");
      }
    }

    // Dub chord stabs on the off-beats, sent to the delay bus.
    if (cfg.stabs && section !== "intro") {
      for (const at of [1, 3])
        for (const m of triad)
          addNote(fx, { start: t0 + at * beat + beat / 2, dur: 0.06, freq: mtof(m + 24), amp: 0.07, wave: "square", decay: 0.08, cutoff: 0.3 });
    }

    // Arpeggio / lead.
    if (cfg.arp && section !== "outro") {
      const steps = cfg.arp.perBeat * 4;
      const variation = Math.floor(b / 8);
      for (let s = 0; s < steps; s++) {
        const p = pattern[(s * (16 / steps) + variation) % 16]!;
        if (p < 0 || rnd() > cfg.arp.prob * (section === "intro" ? 0.5 : 1)) continue;
        const m =
          spec.style === "synthwave"
            ? triad[s % 3]! + 12 * (cfg.arp.octave + (s % 6 >= 3 ? 1 : 0))
            : root + 12 * cfg.arp.octave + PENTATONIC[p % 5]! + 12 * Math.floor(p / 5);
        addNote(cfg.crush ? fx : main, {
          start: t0 + (s * bar) / steps, dur: bar / steps, freq: mtof(m), amp: cfg.arp.amp,
          wave: cfg.arp.wave, decay: cfg.arp.decay, cutoff: 0.35,
        });
      }
    }
    yield;
  }

  // FX bus: feedback delay (3/16) for dub, sample-and-hold bit-crush for glitch.
  if (cfg.stabs) {
    const d = Math.floor(3 * step * SAMPLE_RATE);
    for (let i = d; i < total; i++) fx[i]! += fx[i - d]! * 0.55;
  } else if (cfg.crush) {
    let held = 0;
    for (let i = 0; i < total; i++) {
      if (i % 4 === 0) held = Math.round(fx[i]! * 12) / 12;
      fx[i] = held;
    }
  }

  yield;

  // Mix, tape hiss, fades, normalise.
  let peak = 1e-6;
  let hiss = 0;
  const fadeIn = 1.5 * SAMPLE_RATE;
  const fadeOut = 4 * SAMPLE_RATE;
  for (let i = 0; i < total; i++) {
    hiss += 0.1 * (rnd() * 2 - 1 - hiss);
    let x = main[i]! + fx[i]! + hiss * 0.012;
    if (i < fadeIn) x *= i / fadeIn;
    if (i > total - fadeOut) x *= (total - i) / fadeOut;
    main[i] = x;
    peak = Math.max(peak, Math.abs(x));
  }
  yield;
  const gain = 0.85 / peak;
  for (let i = 0; i < total; i++) main[i] = softClip(main[i]! * gain * 1.2) * 0.9;
  return main;
}

/** Synchronous render (tests, benchmarks). */
export function renderTrack(spec: SynthSpec): Float32Array {
  const steps = renderSteps(spec);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Yields to the event loop without setTimeout's 4 ms clamping. */
const nextTask = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });

/**
 * Renders in slices of about `budgetMs` on the main thread, so playback
 * controls and animations stay responsive while a track is prepared.
 */
export async function renderTrackAsync(spec: SynthSpec, budgetMs = 12): Promise<Float32Array> {
  const steps = renderSteps(spec);
  for (;;) {
    const sliceEnd = performance.now() + budgetMs;
    for (;;) {
      const r = steps.next();
      if (r.done) return r.value;
      if (performance.now() >= sliceEnd) break;
    }
    await nextTask();
  }
}

/** 16-bit mono PCM WAV. */
export function encodeWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i]!)) * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}
