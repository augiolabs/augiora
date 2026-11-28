import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TtsProvider, TtsResult } from "../src/tts/types";
import { ffmpegBin } from "./clip";

/**
 * Mono MP3 at `kbps` (default 64: about 8 KB per second, against 32 KB for 16 kHz WAV). Build scripts only: it needs
 * ffmpeg, which a Worker does not have. Talking-head parts use the same encode as synthesized narration.
 */
export function encodeMp3(wav: Uint8Array, kbps = 64, bin = ffmpegBin()): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "agu-mp3-"));
  try {
    const wavPath = join(dir, "in.wav");
    const mp3 = join(dir, "out.mp3");
    writeFileSync(wavPath, wav);
    execFileSync(
      bin,
      ["-hide_banner", "-loglevel", "error", "-y", "-i", wavPath, "-ac", "1", "-b:a", `${kbps}k`, mp3],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    return new Uint8Array(readFileSync(mp3));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Re-encodes the WAV a voice returns as mono MP3 so a main thread loads quickly on a phone. Words and duration pass
 * through unchanged.
 */
export class Mp3Tts implements TtsProvider {
  constructor(
    private readonly inner: TtsProvider,
    private readonly kbps = 64,
  ) {}

  async synthesize(text: string): Promise<TtsResult> {
    const r = await this.inner.synthesize(text);
    if (r.mime !== "audio/wav") return r;
    return { ...r, audio: encodeMp3(r.audio, this.kbps), mime: "audio/mpeg" };
  }
}
