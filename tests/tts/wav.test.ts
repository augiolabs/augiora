import { describe, expect, it } from "vitest";
import { concatWav, downsampleWav, makeWav, parseWav, wavDuration } from "../../src/tts/wav";

/** Builds a RIFF/WAVE from raw chunks, with per-chunk declared sizes (for streamed data sizes). */
function buildWav(opts: {
  sampleRate: number;
  channels?: number;
  bitsPerSample?: number;
  dataBytes: Uint8Array;
  /** Declared `data` chunk size; defaults to the actual byte count. */
  dataChunkSize?: number;
  extraChunksBeforeData?: { id: string; data: Uint8Array }[];
}): Uint8Array {
  const channels = opts.channels ?? 1;
  const bitsPerSample = opts.bitsPerSample ?? 16;
  const fmt = new Uint8Array(16);
  const fv = new DataView(fmt.buffer);
  fv.setUint16(0, 1, true);
  fv.setUint16(2, channels, true);
  fv.setUint32(4, opts.sampleRate, true);
  fv.setUint32(8, opts.sampleRate * channels * (bitsPerSample / 8), true);
  fv.setUint16(12, channels * (bitsPerSample / 8), true);
  fv.setUint16(14, bitsPerSample, true);

  const chunks: { id: string; data: Uint8Array; declaredSize: number }[] = [
    { id: "fmt ", data: fmt, declaredSize: fmt.length },
  ];
  for (const c of opts.extraChunksBeforeData ?? [])
    chunks.push({ id: c.id, data: c.data, declaredSize: c.data.length });
  chunks.push({ id: "data", data: opts.dataBytes, declaredSize: opts.dataChunkSize ?? opts.dataBytes.length });

  const bodySize = chunks.reduce((n, c) => n + 8 + c.data.length + (c.data.length % 2), 0);
  const out = new Uint8Array(12 + bodySize);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  v.setUint32(4, 4 + bodySize, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8);
  let at = 12;
  for (const c of chunks) {
    out.set(
      [...c.id].map((ch) => ch.charCodeAt(0)),
      at,
    );
    v.setUint32(at + 4, c.declaredSize, true);
    out.set(c.data, at + 8);
    at += 8 + c.data.length + (c.data.length % 2);
  }
  return out;
}

describe("wav", () => {
  it("makeWav then parseWav round-trips", () => {
    const pcm = new Uint8Array([0, 0, 255, 127, 0, 128, 1, 0, 255, 255]);
    const wav = makeWav(pcm, 44100, 2, 16);
    const info = parseWav(wav);
    expect(info.sampleRate).toBe(44100);
    expect(info.channels).toBe(2);
    expect(info.bitsPerSample).toBe(16);
    expect([...info.pcm]).toEqual([...pcm]);
  });

  it("wavDuration of 24000 samples at 24 kHz is 1 s", () => {
    const wav = makeWav(new Uint8Array(24000 * 2), 24000);
    expect(wavDuration(wav)).toBeCloseTo(1, 5);
  });

  it("parseWav accepts a LIST chunk before data and a streamed size (0xFFFFFFFF)", () => {
    const pcm = new Uint8Array([10, 20, 30, 40]);
    const listBody = new Uint8Array([0x49, 0x4e, 0x46, 0x4f, 0x58]); // "INFOX", odd length to exercise padding
    const wav = buildWav({
      sampleRate: 24000,
      dataBytes: pcm,
      dataChunkSize: 0xffffffff,
      extraChunksBeforeData: [{ id: "LIST", data: listBody }],
    });
    const info = parseWav(wav);
    expect(info.sampleRate).toBe(24000);
    expect([...info.pcm]).toEqual([10, 20, 30, 40]);
  });

  it("parseWav uses the rest of the file when the data size is 0 or longer than the file", () => {
    const pcm = new Uint8Array([1, 2, 3, 4, 5, 6]);
    for (const dataChunkSize of [0, 999999]) {
      const wav = buildWav({ sampleRate: 8000, dataBytes: pcm, dataChunkSize });
      expect([...parseWav(wav).pcm]).toEqual([1, 2, 3, 4, 5, 6]);
    }
  });

  it("parseWav rejects non-WAV bytes and non-PCM format", () => {
    expect(() => parseWav(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]))).toThrow("not a PCM WAV file");
    const wav = makeWav(new Uint8Array(4), 8000);
    wav[20] = 3; // change the fmt audio format from 1 (PCM) to 3 (IEEE float)
    expect(() => parseWav(wav)).toThrow("not a PCM WAV file");
  });

  it("concatWav joins and rejects mismatched rates", () => {
    const a = makeWav(new Uint8Array([1, 2, 3, 4]), 24000);
    const b = makeWav(new Uint8Array([5, 6, 7, 8]), 24000);
    const joined = concatWav([a, b]);
    const info = parseWav(joined);
    expect(info.sampleRate).toBe(24000);
    expect([...info.pcm]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(concatWav([a])).toBe(a);
    const c = makeWav(new Uint8Array([9, 10]), 16000);
    expect(() => concatWav([a, c])).toThrow();
  });

  it("downsampleWav 24k to 16k gives 2/3 of the samples and keeps a constant signal constant", () => {
    const n = 24000;
    const pcm = new Uint8Array(n * 2);
    const dv = new DataView(pcm.buffer);
    for (let i = 0; i < n; i++) dv.setInt16(i * 2, 1000, true);
    const down = downsampleWav(makeWav(pcm, 24000), 16000);
    const info = parseWav(down);
    expect(info.sampleRate).toBe(16000);
    expect(info.pcm.length).toBe(16000 * 2);
    const dst = new DataView(info.pcm.buffer, info.pcm.byteOffset, info.pcm.byteLength);
    for (let i = 0; i < 16000; i++) expect(dst.getInt16(i * 2, true)).toBe(1000);
  });

  it("downsampleWav returns the input unchanged when the rate is already low enough", () => {
    const wav = makeWav(new Uint8Array(320), 16000);
    expect(downsampleWav(wav, 24000)).toBe(wav);
  });

  it("downsampleWav throws on stereo", () => {
    const wav = makeWav(new Uint8Array(8), 24000, 2, 16);
    expect(() => downsampleWav(wav, 16000)).toThrow();
  });
});
