import { describe, expect, it } from "vitest";
import {
  MIN_RECORDING_MS,
  Mic,
  type MicNotice,
  type MicState,
  type RecorderLike,
  type StreamLike,
} from "../../src/player/mic";

class FakeRecorder implements RecorderLike {
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  started = false;
  /** How many times stop() ran; a recorder that stopped on its own must not be stopped again. */
  stops = 0;
  private ended = false;
  constructor(private readonly bytes: number) {}
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stops++;
    if (this.ended) return; // stop() after a self-stop does nothing, like a real recorder
    this.emit();
  }
  /** Simulates the recorder stopping on its own (e.g. iOS backgrounds the tab). */
  selfStop(): void {
    this.emit();
  }
  private emit(): void {
    this.ended = true;
    if (this.bytes > 0) this.ondataavailable?.({ data: new Blob([new Uint8Array(this.bytes)]) });
    this.onstop?.();
  }
}

function setup(opts: { type?: string | null; denied?: boolean; bytes?: number; deferred?: boolean } = {}) {
  let t = 0;
  const stopped: number[] = [];
  const recorders: FakeRecorder[] = [];
  const sent: { size: number; type: string; meta: string }[] = [];
  const states: MicState[] = [];
  const notices: MicNotice[] = [];
  let asks = 0;
  let resolveStream: ((s: StreamLike) => void) | null = null;
  const stream = (): StreamLike => ({ getTracks: () => [{ stop: () => stopped.push(t) }] });
  const mic = new Mic<string>({
    recorderType: () => (opts.type === undefined ? "audio/webm" : opts.type),
    getUserMedia: async () => {
      asks++;
      if (opts.denied) throw new Error("denied");
      if (opts.deferred) return new Promise<StreamLike>((resolve) => (resolveStream = resolve));
      return stream();
    },
    createRecorder: () => {
      const r = new FakeRecorder(opts.bytes ?? 100);
      recorders.push(r);
      return r;
    },
    now: () => t,
    send: (blob, meta) => sent.push({ size: blob.size, type: blob.type, meta }),
    onState: (s) => states.push(s),
    onNotice: (n) => notices.push(n),
  });
  return {
    mic,
    sent,
    states,
    notices,
    stopped,
    recorders,
    asks: () => asks,
    advance: (ms: number) => (t += ms),
    stream,
    resolveStream: (s: StreamLike) => resolveStream!(s),
  };
}

describe("Mic", () => {
  it("asks for the microphone once and keeps it across pauses", async () => {
    const s = setup();
    await s.mic.toggle();
    expect(s.mic.state).toBe("on");
    s.mic.pause("a");
    s.advance(1000);
    s.mic.play();
    s.mic.pause("b");
    s.advance(1000);
    s.mic.play();
    expect(s.asks()).toBe(1);
    expect(s.stopped).toHaveLength(0);
    expect(s.sent.map((x) => x.meta)).toEqual(["a", "b"]);
  });

  it("toggle on, pause, play sends the audio with the context taken at the pause", async () => {
    const s = setup();
    await s.mic.toggle();
    s.mic.pause("part 1 @ 4.2");
    expect(s.mic.state).toBe("listening");
    expect(s.recorders[0]!.started).toBe(true);
    s.advance(1500);
    s.mic.play();
    expect(s.sent).toEqual([{ size: 100, type: "audio/webm", meta: "part 1 @ 4.2" }]);
    expect(s.mic.state).toBe("on");
    expect(s.states).toEqual(["on", "listening", "on"]);
  });

  it("a pause without the mic records and sends nothing", () => {
    const s = setup();
    s.mic.pause("x");
    s.mic.play();
    expect(s.recorders).toHaveLength(0);
    expect(s.sent).toHaveLength(0);
    expect(s.mic.state).toBe("off");
  });

  it(`drops recordings shorter than ${MIN_RECORDING_MS} ms`, async () => {
    const s = setup();
    await s.mic.toggle();
    s.mic.pause("x");
    s.advance(MIN_RECORDING_MS - 1);
    s.mic.play();
    expect(s.sent).toHaveLength(0);
    expect(s.notices).toHaveLength(0);
  });

  it("an empty recording sends nothing and says so", async () => {
    const s = setup({ bytes: 0 });
    await s.mic.toggle();
    s.mic.pause("x");
    s.advance(2000);
    s.mic.play();
    expect(s.sent).toHaveLength(0);
    expect(s.notices).toEqual(["empty"]);
  });

  it("turning the mic off while recording cancels without sending and releases the mic", async () => {
    const s = setup();
    await s.mic.toggle();
    s.mic.pause("x");
    s.advance(2000);
    await s.mic.toggle();
    expect(s.mic.state).toBe("off");
    expect(s.stopped).toHaveLength(1);
    s.mic.play();
    expect(s.sent).toHaveLength(0);
    expect(s.states.at(-1)).toBe("off");
  });

  it("falls back to typing when recording is not available or access is denied", async () => {
    const none = setup({ type: null });
    await none.mic.toggle();
    expect(none.mic.state).toBe("off");
    expect(none.notices).toEqual(["unavailable"]);
    expect(none.asks()).toBe(0);

    const denied = setup({ denied: true });
    await denied.mic.toggle();
    expect(denied.mic.state).toBe("off");
    expect(denied.notices).toEqual(["denied"]);
  });

  it("a recorder error goes back to mic on and sends nothing", async () => {
    const s = setup();
    await s.mic.toggle();
    s.mic.pause("x");
    s.recorders[0]!.onerror?.();
    expect(s.mic.state).toBe("on");
    expect(s.notices).toEqual(["failed"]);
    s.advance(2000);
    s.mic.play();
    expect(s.sent).toHaveLength(0);
  });

  it("a recorder that stops on its own stays listening and sends its chunks on play", async () => {
    const s = setup();
    await s.mic.toggle();
    s.mic.pause("x");
    s.advance(2000);
    s.recorders[0]!.selfStop();
    expect(s.mic.state).toBe("listening");
    s.mic.play();
    expect(s.sent).toEqual([{ size: 100, type: "audio/webm", meta: "x" }]);
    expect(s.recorders[0]!.stops).toBe(0); // end() must not stop an already-stopped recorder again
    expect(s.mic.state).toBe("on");
  });

  it("a cancel tap while the mic is opening stays off, then a re-tap opens it", async () => {
    const s = setup({ deferred: true });
    const opening = s.mic.toggle();
    expect(s.asks()).toBe(1);
    await s.mic.toggle(); // second tap while getUserMedia is pending: cancel
    s.resolveStream(s.stream());
    await opening;
    expect(s.mic.state).toBe("off");
    expect(s.stopped).toHaveLength(1); // the tracks were released
    expect(s.states).toEqual([]); // never showed "on"

    const reopening = s.mic.toggle(); // a plain re-tap still opens the mic
    expect(s.asks()).toBe(2);
    s.resolveStream(s.stream());
    await reopening;
    expect(s.mic.state).toBe("on");
    expect(s.states).toEqual(["on"]);
  });
});
