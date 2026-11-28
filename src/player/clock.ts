export type Tick = { t: number; stop: "pause" | "end" | null };

/** Turns the audio element's currentTime into a playback position that halts at narration pauses. Audio is the clock. */
export class PauseClock {
  private passed: boolean[];

  constructor(
    private pauses: number[],
    private duration: number,
  ) {
    this.passed = pauses.map(() => false);
  }

  /** Re-arm every pause after `from`; pauses at or before it count as already passed. */
  reset(from = 0): void {
    this.passed = this.pauses.map((p) => p <= from);
  }

  /** Call once per frame with the audio time. A stop clamps `t` to the pause time and fires once. */
  tick(audioTime: number): Tick {
    for (let i = 0; i < this.pauses.length; i++) {
      const p = this.pauses[i] as number;
      if (!this.passed[i] && audioTime >= p) {
        this.passed[i] = true;
        return { t: p, stop: "pause" };
      }
    }
    if (audioTime >= this.duration) return { t: this.duration, stop: "end" };
    return { t: audioTime, stop: null };
  }
}
