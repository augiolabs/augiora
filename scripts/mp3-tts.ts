import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TtsProvider, TtsResult } from "../src/tts/types";
import { ffmpegBin } from "./clip";

/**
 * Re-encodes the WAV a voice returns as mono MP3 (64 kbit/s by default: about 8 KB per second against 48 KB for 24 kHz WAV), so a
 * main thread loads quickly on a phone. Words and duration pass through unchanged. Build scripts only: it needs ffmpeg, which a Worker does not have.
 */
export class Mp3Tts implements TtsProvider {
  constructor(
    private readonly inner: TtsProvider,
    private readonly kbps = 64,
  ) {}

  async synthesize(text: string): Promise<TtsResult> {
    const r = await this.inner.synthesize(text);
    if (r.mime !== "audio/wav") return r;
    const dir = mkdtempSync(join(tmpdir(), "agu-mp3-"));
    try {
      const wav = join(dir, "in.wav");
      const mp3 = join(dir, "out.mp3");
      writeFileSync(wav, r.audio);
      execFileSync(
        ffmpegBin(),
        ["-hide_banner", "-loglevel", "error", "-y", "-i", wav, "-ac", "1", "-b:a", `${this.kbps}k`, mp3],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      return { ...r, audio: new Uint8Array(readFileSync(mp3)), mime: "audio/mpeg" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
