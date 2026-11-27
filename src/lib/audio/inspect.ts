/**
 * Automatic quality detection for uploaded masters, entirely in the browser
 * (nothing is uploaded).
 *
 * 1. Header (instant): WAV/FLAC/AIFF give bit depth and sample rate, MP3 its
 *    bitrate, M4A whether it is ALAC (lossless) or AAC.
 * 2. Content analysis (a few seconds, lossless files above CD quality): the
 *    file is decoded and checked for
 *    - fake 24-bit: 16-bit audio padded with zeros (exact test);
 *    - upsampling: a 96/192 kHz file with nothing above 22 kHz, i.e. a CD
 *      master converted up (spectral heuristic, reported as "probable").
 *
 *   real > 16-bit, or > 48 kHz with real content   → Hi-Res
 *   lossless 16-bit at 44.1–48 kHz                 → Lossless (CD quality)
 *   lossy, or lossless below CD quality            → Standard (320 kbps)
 */
import type { Tier } from "@/lib/kaspa/types";
import { activeLocale } from "@/lib/i18n";
import { tr } from "@/lib/i18n";

export type AudioFormat = "wav" | "flac" | "aiff" | "mp3" | "m4a" | "ogg";

export type MasterInfo = {
  format: AudioFormat;
  /** Codec when the container is ambiguous (M4A: ALAC or AAC). */
  codec?: "alac" | "aac";
  lossless: boolean;
  sampleRate?: number;
  /** Bit depth declared by the container. */
  bitDepth?: number;
  /** Lossy files: bitrate in kbps (average for VBR). */
  bitrateKbps?: number;
  vbr?: boolean;
  /** Content analysis results, when it ran. */
  analysis?: {
    status: "done" | "skipped";
    /** Bits actually used (16 when a 24-bit file only carries 16-bit audio). */
    effectiveBits?: number;
    /** No content above 22 kHz in a high sample rate file. */
    upsampled?: boolean;
    reason?: string;
  };
  /** Human-readable caveats shown to the artist. */
  warnings: string[];
  /** Best stream quality this file allows. */
  maxQuality: Tier;
  /** Default quality to publish when the analysis has doubts (≤ maxQuality). */
  suggestedQuality?: Tier;
};

export const AUDIO_EXTENSIONS = [".wav", ".flac", ".aif", ".aiff", ".mp3", ".m4a", ".aac", ".ogg"];

const FORMAT_BY_EXT: Record<string, AudioFormat> = {
  wav: "wav",
  flac: "flac",
  aif: "aiff",
  aiff: "aiff",
  mp3: "mp3",
  m4a: "m4a",
  aac: "m4a",
  ogg: "ogg",
};

type Specs = { sampleRate: number; bitDepth: number };
const ascii = (v: DataView, at: number, n: number) =>
  at + n > v.byteLength ? "" : String.fromCharCode(...Array.from({ length: n }, (_, i) => v.getUint8(at + i)));

function parseWav(v: DataView): Specs | null {
  if (ascii(v, 0, 4) !== "RIFF" || ascii(v, 8, 4) !== "WAVE") return null;
  for (let o = 12; o + 8 <= v.byteLength; ) {
    const size = v.getUint32(o + 4, true);
    if (ascii(v, o, 4) === "fmt " && o + 24 <= v.byteLength) {
      return { sampleRate: v.getUint32(o + 12, true), bitDepth: v.getUint16(o + 22, true) };
    }
    o += 8 + size + (size & 1);
  }
  return null;
}

function parseFlac(v: DataView): Specs | null {
  // "fLaC", then the STREAMINFO block (type 0) whose data starts at byte 8.
  if (ascii(v, 0, 4) !== "fLaC" || v.byteLength < 22 || (v.getUint8(4) & 0x7f) !== 0) return null;
  const b = (i: number) => v.getUint8(i);
  return {
    sampleRate: (b(18) << 12) | (b(19) << 4) | (b(20) >> 4),
    bitDepth: (((b(20) & 1) << 4) | (b(21) >> 4)) + 1,
  };
}

function parseAiff(v: DataView): Specs | null {
  if (ascii(v, 0, 4) !== "FORM" || !["AIFF", "AIFC"].includes(ascii(v, 8, 4))) return null;
  for (let o = 12; o + 8 <= v.byteLength; ) {
    const size = v.getUint32(o + 4);
    if (ascii(v, o, 4) === "COMM" && o + 26 <= v.byteLength) {
      // Sample rate is an 80-bit IEEE extended float.
      const exponent = v.getUint16(o + 16) & 0x7fff;
      const mantissa = v.getUint32(o + 18);
      return { bitDepth: v.getInt16(o + 14), sampleRate: Math.round(mantissa * 2 ** (exponent - 16383 - 31)) };
    }
    o += 8 + size + (size & 1);
  }
  return null;
}

const MP3_KBPS = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as Record<number, number[]>;

/** First MPEG Layer III frame: bitrate, or the average from a Xing/Info header (VBR). */
function parseMp3(v: DataView): { bitrateKbps: number; sampleRate: number; vbr: boolean } | null {
  let o = 0;
  if (ascii(v, 0, 3) === "ID3" && v.byteLength > 10) {
    const size = ((v.getUint8(6) & 0x7f) << 21) | ((v.getUint8(7) & 0x7f) << 14) | ((v.getUint8(8) & 0x7f) << 7) | (v.getUint8(9) & 0x7f);
    o = 10 + size + (v.getUint8(5) & 0x10 ? 10 : 0);
  }
  for (; o + 4 < v.byteLength; o++) {
    if (v.getUint8(o) !== 0xff || (v.getUint8(o + 1) & 0xe0) !== 0xe0) continue;
    const b1 = v.getUint8(o + 1);
    const b2 = v.getUint8(o + 2);
    const version = (b1 >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layer = (b1 >> 1) & 3; // 1 = Layer III
    const kbps = (version === 3 ? MP3_KBPS.v1 : MP3_KBPS.v2)[b2 >> 4];
    const sampleRate = MP3_RATES[version]?.[(b2 >> 2) & 3];
    if (layer !== 1 || version === 1 || !kbps || !sampleRate) continue;

    // Xing/Info header sits after the side information of the first frame.
    const mono = (v.getUint8(o + 3) >> 6) === 3;
    const sideInfo = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
    const x = o + 4 + sideInfo;
    const tag = ascii(v, x, 4);
    if ((tag === "Xing" || tag === "Info") && x + 16 <= v.byteLength) {
      const flags = v.getUint32(x + 4);
      if (flags & 1 && flags & 2) {
        const frames = v.getUint32(x + 8);
        const bytes = v.getUint32(x + 12);
        const seconds = (frames * (version === 3 ? 1152 : 576)) / sampleRate;
        if (seconds > 0) return { bitrateKbps: Math.round((bytes * 8) / seconds / 1000), sampleRate, vbr: tag === "Xing" };
      }
    }
    return { bitrateKbps: kbps, sampleRate, vbr: false };
  }
  return null;
}

/** M4A/MP4: the sample description says "alac" (lossless) or "mp4a" (AAC). */
function m4aCodec(...views: DataView[]): "alac" | "aac" | null {
  for (const v of views) {
    for (let o = 0; o + 8 <= v.byteLength; o++) {
      if (v.getUint8(o) !== 0x73 || ascii(v, o, 4) !== "stsd") continue;
      const window = ascii(v, o, Math.min(64, v.byteLength - o));
      if (window.includes("alac")) return "alac";
      if (window.includes("mp4a")) return "aac";
    }
  }
  return null;
}

export function qualityFor(lossless: boolean, specs: Partial<Specs>): Tier {
  if (!lossless) return "STANDARD";
  const { bitDepth = 16, sampleRate = 44100 } = specs;
  if (bitDepth > 16 || sampleRate > 48000) return "HIRES";
  if (bitDepth >= 16 && sampleRate >= 44100) return "LOSSLESS";
  return "STANDARD";
}

export function formatFromName(name: string): AudioFormat | null {
  return FORMAT_BY_EXT[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? null;
}

/** Step 1: header only, instant. */
export async function inspectAudioFile(file: File): Promise<MasterInfo> {
  const format = formatFromName(file.name) ?? "mp3";
  const head = new DataView(await file.slice(0, 64 * 1024).arrayBuffer());
  const warnings: string[] = [];

  if (format === "mp3") {
    const mp3 = parseMp3(head);
    if (mp3 && mp3.bitrateKbps < 256) warnings.push(tr("err.kbpsBelowTheStandard", { a: mp3.bitrateKbps }));
    return { format, lossless: false, ...mp3, warnings, maxQuality: "STANDARD" };
  }
  if (format === "m4a") {
    // The sample description may be at the end of the file ("moov" last).
    const tail = new DataView(await file.slice(Math.max(0, file.size - 512 * 1024)).arrayBuffer());
    const codec = m4aCodec(head, tail) ?? "aac";
    const lossless = codec === "alac";
    return { format, codec, lossless, warnings, maxQuality: lossless ? "LOSSLESS" : "STANDARD" };
  }
  if (format === "ogg") return { format, lossless: false, warnings, maxQuality: "STANDARD" };

  const specs = format === "wav" ? parseWav(head) : format === "flac" ? parseFlac(head) : parseAiff(head);
  if (!specs) warnings.push(tr("err.unreadableHeaderCdQuality"));
  else if (qualityFor(true, specs) === "STANDARD")
    warnings.push(tr("err.bitKhzBelowCd", { a: specs.bitDepth, b: specs.sampleRate / 1000 }));
  return { format, lossless: true, ...specs, warnings, maxQuality: qualityFor(true, specs ?? {}) };
}

/** Whether step 2 (content analysis) can change the verdict for this file. */
export const needsAnalysis = (m: MasterInfo) => m.lossless && m.maxQuality === "HIRES" && m.analysis === undefined;

const MAX_ANALYSED_BYTES = 400 * 1024 * 1024;

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

/** Share of non-silent samples that use more than 16 bits of precision. */
function beyond16Bits(data: Float32Array): number | null {
  let loud = 0;
  let fine = 0;
  const step = Math.max(1, Math.floor(data.length / 400_000));
  for (let i = 0; i < data.length; i += step) {
    const x = data[i]!;
    if (Math.abs(x) < 1e-4) continue;
    loud++;
    const scaled = x * 32768;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-3) fine++;
  }
  return loud < 1000 ? null : fine / loud;
}

/** Energy above 22 kHz relative to the whole spectrum, over a few windows. */
function ultrasonicRatio(data: Float32Array, sampleRate: number): number | null {
  const N = 4096;
  if (data.length < N * 4) return null;
  const cut = Math.floor((22000 / sampleRate) * N);
  let high = 0;
  let total = 0;
  for (let w = 1; w <= 8; w++) {
    const start = Math.floor((data.length * w) / 10) - N / 2;
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = data[start + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))); // Hann
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      const p = re[k]! ** 2 + im[k]! ** 2;
      total += p;
      if (k >= cut) high += p;
    }
  }
  return total < 1e-9 ? null : high / total;
}

/**
 * Step 2: decodes the file and checks what the header claims. Returns the
 * master with `analysis` filled and `maxQuality` possibly lowered.
 */
export async function analyseMaster(file: File, master: MasterInfo): Promise<MasterInfo> {
  const skip = (reason: string): MasterInfo => ({ ...master, analysis: { status: "skipped", reason } });
  if (file.size > MAX_ANALYSED_BYTES) return skip(tr("err.fileTooLargeTo"));
  if (!master.sampleRate) return skip(tr("err.unknownSampleRate"));

  let decoded: AudioBuffer;
  try {
    // Same rate as the file, so nothing gets resampled before the checks.
    const ctx = new OfflineAudioContext(1, 1, master.sampleRate);
    decoded = await ctx.decodeAudioData(await file.arrayBuffer());
  } catch {
    return skip(master.format === "aiff" ? tr("err.thisBrowserDoesnT") : tr("err.canTDecodeIn"));
  }

  const data = decoded.getChannelData(0);
  const fineShare = (master.bitDepth ?? 16) > 16 ? beyond16Bits(data) : null;
  const effectiveBits = fineShare === null ? master.bitDepth : fineShare < 0.001 ? 16 : master.bitDepth;
  const ratio = master.sampleRate > 48000 ? ultrasonicRatio(data, master.sampleRate) : null;
  // −100 dB above 22 kHz: a resampled CD master; real hi-res keeps some air.
  const upsampled = ratio !== null && ratio < 1e-10;

  const warnings = [...master.warnings];
  if (effectiveBits === 16 && (master.bitDepth ?? 16) > 16)
    warnings.push(tr("err.bitFileButThe", { a: master.bitDepth ?? 24 }));
  if (upsampled)
    warnings.push(tr("err.nothingAbove22Khz"));

  // Padded bits are a certainty and cap the tier. Upsampling is a heuristic:
  // it only changes the default, the artist can still pick Hi-Res.
  const maxQuality = qualityFor(true, { bitDepth: effectiveBits, sampleRate: upsampled && effectiveBits === 16 ? 44100 : master.sampleRate });
  return {
    ...master,
    analysis: { status: "done", effectiveBits, upsampled },
    warnings,
    maxQuality,
    suggestedQuality: upsampled && maxQuality === "HIRES" ? "LOSSLESS" : maxQuality,
  };
}

/** "WAV · 24-bit / 96 kHz", "MP3 · 320 kbps", "M4A · ALAC" */
export function describeMaster(m: MasterInfo): string {
  const name = m.format.toUpperCase();
  if (m.format === "m4a") return `${name} · ${m.codec === "alac" ? tr("err.alacLossless") : tr("err.aacCompressed")}`;
  if (!m.lossless) return m.bitrateKbps ? `${name} · ${m.bitrateKbps} kbps${m.vbr ? " VBR" : ""}` : tr("err.compressed", { a: name });
  if (!m.bitDepth || !m.sampleRate) return tr("err.lossless", { a: name });
  const bits = m.analysis?.effectiveBits && m.analysis.effectiveBits < m.bitDepth ? `${m.bitDepth}→${m.analysis.effectiveBits}` : m.bitDepth;
  return `${name} · ${bits}-bit / ${(m.sampleRate / 1000).toLocaleString(activeLocale())} kHz`;
}
