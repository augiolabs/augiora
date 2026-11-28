/** A parsed PCM WAV: the raw sample bytes plus the format that describes them. */
export type WavInfo = {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  /** The `data` chunk payload (16-bit PCM samples interleaved per channel). */
  pcm: Uint8Array;
};

/** Reads a four-character ASCII chunk id at `o` without allocating a string view. */
function fourcc(b: Uint8Array, o: number): string {
  return String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);
}

/**
 * Walks RIFF chunks and returns the PCM payload plus its format. Requires a `fmt ` chunk with
 * format 1 (PCM) and a `data` chunk. Streamed WAVs whose `data` size is 0, 0xFFFFFFFF, or longer
 * than the file use the rest of the file. Odd chunk sizes are padded to even as RIFF requires.
 * Throws `Error("not a PCM WAV file")` on anything else.
 */
export function parseWav(b: Uint8Array): WavInfo {
  if (b.length < 12 || fourcc(b, 0) !== "RIFF" || fourcc(b, 8) !== "WAVE") {
    throw new Error("not a PCM WAV file");
  }
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let haveFmt = false;
  let pcm: Uint8Array | null = null;
  let at = 12;
  while (at + 8 <= b.length) {
    const id = fourcc(b, at);
    const size = dv.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || dv.getUint16(body, true) !== 1) throw new Error("not a PCM WAV file");
      channels = dv.getUint16(body + 2, true);
      sampleRate = dv.getUint32(body + 4, true);
      bitsPerSample = dv.getUint16(body + 14, true);
      haveFmt = true;
    } else if (id === "data") {
      let len = size;
      if (len === 0 || len === 0xffffffff || body + len > b.length) len = b.length - body;
      pcm = b.subarray(body, body + len);
      break;
    }
    at = body + size + (size % 2);
  }
  if (pcm === null || !haveFmt) throw new Error("not a PCM WAV file");
  return { sampleRate, channels, bitsPerSample, pcm };
}

/** A minimal 44-byte-header PCM WAV around `pcm` (no LIST or other chunks). */
export function makeWav(pcm: Uint8Array, sampleRate: number, channels = 1, bitsPerSample = 16): Uint8Array {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const out = new Uint8Array(44 + pcm.length);
  const dv = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  dv.setUint32(4, 36 + pcm.length, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  dv.setUint32(16, 16, true); // fmt chunk size
  dv.setUint16(20, 1, true); // PCM format
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, byteRate, true);
  dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, bitsPerSample, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  dv.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** Duration of a PCM WAV in seconds. */
export function wavDuration(b: Uint8Array): number {
  const { sampleRate, channels, bitsPerSample, pcm } = parseWav(b);
  const frames = pcm.length / ((channels * bitsPerSample) / 8);
  return frames / sampleRate;
}

/** Concatenates WAVs of the same format into one. A single part is returned as is. */
export function concatWav(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 0) throw new Error("concatWav needs at least one part");
  if (parts.length === 1) return parts[0]!;
  const parsed = parts.map(parseWav);
  const first = parsed[0]!;
  for (let i = 1; i < parsed.length; i++) {
    const p = parsed[i]!;
    if (p.sampleRate !== first.sampleRate || p.channels !== first.channels || p.bitsPerSample !== first.bitsPerSample) {
      throw new Error("concatWav parts must share sample rate, channels and bit depth");
    }
  }
  const total = parsed.reduce((n, p) => n + p.pcm.length, 0);
  const pcm = new Uint8Array(total);
  let at = 0;
  for (const p of parsed) {
    pcm.set(p.pcm, at);
    at += p.pcm.length;
  }
  return makeWav(pcm, first.sampleRate, first.channels, first.bitsPerSample);
}

/**
 * Resamples a 16-bit mono PCM WAV down to `targetRate` by linear interpolation. Returns the input
 * unchanged when its rate is already at or below `targetRate`. Throws on stereo or non-16-bit WAVs.
 */
export function downsampleWav(b: Uint8Array, targetRate: number): Uint8Array {
  const { sampleRate, channels, bitsPerSample, pcm } = parseWav(b);
  if (channels !== 1 || bitsPerSample !== 16) throw new Error("downsampleWav requires 16-bit mono WAV");
  if (sampleRate <= targetRate) return b;
  const inFrames = Math.floor(pcm.length / 2);
  const outFrames = Math.floor((inFrames * targetRate) / sampleRate);
  const ratio = sampleRate / targetRate;
  const src = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const outPcm = new Uint8Array(outFrames * 2);
  const dst = new DataView(outPcm.buffer);
  for (let i = 0; i < outFrames; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const i1 = Math.min(i0 + 1, inFrames - 1);
    const s0 = src.getInt16(i0 * 2, true);
    const s1 = src.getInt16(i1 * 2, true);
    dst.setInt16(i * 2, Math.round(s0 + (s1 - s0) * frac), true);
  }
  return makeWav(outPcm, targetRate, 1, 16);
}
