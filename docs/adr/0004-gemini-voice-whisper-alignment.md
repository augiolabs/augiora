# Gemini voices the narration, Whisper times it against the script

Date: 2026-11-19 · Status: accepted

Narration is voiced by Google Gemini TTS (`gemini-3.8-flash-tts`), replacing the ElevenLabs voice of 2026-10-31. Gemini
returns no word times, so Workers AI Whisper (`@cf/openai/whisper-large-v3-turbo`, with the augio's language set)
transcribes the audio, and `alignWords` in `src/tts/align.ts` maps the recognised words onto the known script; captions
and the monogram run on those times. Decided in `docs/spec.md` ("Infrastructure and limits") and as q8 in
`docs/handoff-augio-mvp.md`, which estimated $0.015-0.023 per answer.

## Consequences

- Custom Gemini voices belong to one Google project, so the platform, not the creator, voices and aligns every augio
  (`docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md`).
- Alignment quality depends on recognition: locally, 100 % of Spanish and 97 % of Hungarian words matched, and English
  terms inside Hungarian narration are the known weak spot ("RAG-ben" heard as "rákban").
