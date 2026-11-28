/** Extract a clip's own audio for alignment and for the part's speech file. Build scripts only: it needs ffmpeg. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegBin } from "./clip";

/**
 * 16 kHz mono PCM WAV of the clip's audio track, which is what Whisper aligns and what `encodeMp3` then ships.
 * Throws when the file has no audio track.
 */
export function extractClipWav(file: string, bin = ffmpegBin()): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "agu-speech-"));
  try {
    const wav = join(dir, "speech.wav");
    execFileSync(
      bin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        file,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        wav,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    return new Uint8Array(readFileSync(wav));
  } catch (e) {
    const err = e as { stderr?: Buffer | string };
    const stderr =
      err.stderr === undefined ? "" : typeof err.stderr === "string" ? err.stderr : err.stderr.toString("utf8");
    const detail = (stderr || String(e)).split("\n").slice(-6).join("\n");
    throw new Error(`could not extract audio from ${file}:\n${detail}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
