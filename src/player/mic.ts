/** Shorts-style microphone: turned on once, every pause of playback records, play stops and sends. */

export type StreamLike = { getTracks(): { stop(): void }[] };
export type RecorderLike = {
  readonly mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
};

export type MicState = "off" | "on" | "listening";
export type MicNotice = "unavailable" | "denied" | "failed" | "empty";

export type MicDeps<M> = {
  /** The MediaRecorder type to use, or null when recording is not available. */
  recorderType(): string | null;
  getUserMedia(): Promise<StreamLike>;
  createRecorder(stream: StreamLike, mimeType: string): RecorderLike;
  now(): number;
  send(blob: Blob, meta: M): void;
  onState(state: MicState): void;
  onNotice(notice: MicNotice): void;
};

/** Recordings shorter than this are taken as a pause with nothing said and are dropped. */
export const MIN_RECORDING_MS = 700;

type Take<M> = {
  rec: RecorderLike;
  type: string;
  chunks: Blob[];
  meta: M;
  t0: number;
  ms: number;
  send: boolean;
  failed: boolean;
  selfStopped: boolean;
};

export class Mic<M> {
  private stream: StreamLike | null = null;
  private take: Take<M> | null = null;
  private opening = false;
  private cancelPending = false;

  constructor(private readonly deps: MicDeps<M>) {}

  get state(): MicState {
    return this.take ? "listening" : this.stream ? "on" : "off";
  }

  /** Mic button: asks for the microphone once and keeps the stream, or cancels any recording and releases it. */
  async toggle(): Promise<void> {
    if (this.opening) {
      // A tap while the permission prompt is up means "cancel the request".
      this.cancelPending = true;
      return;
    }
    if (this.stream) return this.off();
    const type = this.deps.recorderType();
    if (!type) return this.deps.onNotice("unavailable");
    this.opening = true;
    try {
      const stream = await this.deps.getUserMedia();
      if (this.cancelPending) {
        // Cancelled while the prompt was pending: release the tracks and stay off.
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
    } catch {
      this.deps.onNotice("denied");
      return;
    } finally {
      this.opening = false;
      this.cancelPending = false;
    }
    this.deps.onState("on");
  }

  off(): void {
    const stream = this.stream;
    if (!stream) return;
    this.stream = null;
    this.cancel();
    stream.getTracks().forEach((t) => t.stop());
    this.deps.onState("off");
  }

  /** Playback paused: start recording if the mic is on. `meta` travels with the recording to `send`. */
  pause(meta: M): void {
    if (!this.stream || this.take) return;
    const type = this.deps.recorderType();
    if (!type) return this.deps.onNotice("unavailable");
    let rec: RecorderLike;
    try {
      rec = this.deps.createRecorder(this.stream, type);
    } catch {
      return this.deps.onNotice("failed");
    }
    const take: Take<M> = {
      rec,
      type,
      chunks: [],
      meta,
      t0: this.deps.now(),
      ms: 0,
      send: false,
      failed: false,
      selfStopped: false,
    };
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) take.chunks.push(e.data);
    };
    rec.onstop = () => this.stopped(take);
    rec.onerror = () => {
      take.failed = true;
      if (this.take === take) {
        this.take = null;
        this.deps.onState("on");
      }
      this.deps.onNotice("failed");
    };
    try {
      rec.start();
    } catch {
      return this.deps.onNotice("failed");
    }
    this.take = take;
    this.deps.onState("listening");
  }

  /** Playback resumed: stop recording and send it. */
  play(): void {
    this.end(true);
  }

  /** Stop recording without sending; the mic stays on. */
  cancel(): void {
    this.end(false);
  }

  private end(send: boolean): void {
    const take = this.take;
    if (!take) return;
    take.send = send;
    this.take = null;
    if (this.stream) this.deps.onState("on");
    if (take.selfStopped) {
      // The recorder stopped on its own: finalize its chunks without calling stop() again.
      this.stopped(take);
      return;
    }
    take.ms = this.deps.now() - take.t0;
    try {
      take.rec.stop();
    } catch {
      /* already stopped */
    }
  }

  private stopped(take: Take<M>): void {
    if (take.failed) return;
    if (this.take === take) {
      // The recorder stopped without being asked: keep its chunks and stay "listening".
      take.selfStopped = true;
      take.ms = this.deps.now() - take.t0;
      return;
    }
    if (!take.send || take.ms < MIN_RECORDING_MS) return;
    const blob = new Blob(take.chunks, { type: take.rec.mimeType || take.type });
    if (blob.size > 0) this.deps.send(blob, take.meta);
    else this.deps.onNotice("empty");
  }
}
