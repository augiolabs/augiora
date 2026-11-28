# A talking-head part plays an extracted audio track

Date: 2026-11-28 · Status: accepted

A part may name one clip as its speech (`speech: { clip }` on the part; `npm run clip -- import --audio` keeps the
voice on the mp4). Publish extracts a mono 64 kbit/s MP3, Whisper aligns it to the narration (the transcript), and
`speech/part-N.json` carries those words the way uploaded speech already does. The player keeps every `<video>` muted
and plays that MP3 through the existing `<audio>` element, which stays the clock, the only sound and the level-meter
source. For that pane, recording time equals part time (`from` 0, `speed` 1, no inserted pauses), and the video is
seeked when it drifts by more than 80 ms. The Worker replays the speech file and never calls a voice. Decided in
`docs/spec.md` ("Talking to camera").

## Alternatives

- Unmute the `<video>` and let it be the clock. That reopens iOS autoplay (a gesture per element, and again when the
  source changes), routes video through Web Audio for the meter (a second CORS path), and drops the one playback
  path every part already shares.
- Point `speech.audio` at the mp4. The speech file's mime allow-list is `audio/mpeg` or `audio/wav`, and the player
  would then have two clocks.

## Consequences

- A thread may mix synthesized parts and talking-head parts. Loudness is not matched; the creator's edit owns it.
- Follow-ups stay TTS. The existing AI label and spoken line are the disclosure.
- Upload caps stay 50 MiB per file and 300 MiB per version. There is no transcode on the platform.
- A transcript edit changes the text hash, so it is a new publish and a new alignment. Captions follow the transcript.
- The monogram stays in its usual corner, including when a face fills the frame.
