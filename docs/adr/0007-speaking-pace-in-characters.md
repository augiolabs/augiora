# Speaking pace is spoken characters per second

Date: 2026-11-29 · Status: accepted

An augio may set `voice.charsPerSec` in `augio.json`, a number from 8 to 25. When it is omitted the pace is 15.5, the rate the
length check and the silent voice already used. `estimateSeconds`, `FakeTts` and the frame sheet all divide spoken
characters by that one number, so a calm voice and a quick voice are judged and previewed on their own clock. Published Gemini
recordings keep the word times Whisper measured from the audio. Decided while fixing the single rate in
`scripts/thread-check.ts` and `src/tts/fake.ts`.

## Alternatives

Words per minute was the other candidate, because that is how people describe a calm voice (~120 wpm) and a fast one
(~170 wpm). It was rejected. The timing code counts characters of spoken text, and augios are English, Hungarian or
Spanish, whose words are different lengths. One words-per-minute conversion would be a hidden average that is wrong for
at least one of those languages. Characters per second is the unit the clock already uses, and it is the same sum for
every language.

## Consequences

- An augio published without the field keeps today's 15.5. Adding the field is expand-only: old files still parse.
- A value outside 8 to 25 is refused. That window covers the calm and fast examples with room for a slower reading and
  a quicker narrator, and it rejects a words-per-minute number typed into the field by mistake.
- The silent preview and the 30-60 second window move together. A later Gemini take keeps the word times Whisper
  measures from that audio.
