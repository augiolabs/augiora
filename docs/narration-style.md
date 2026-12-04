# Narration style

Rules for every agu narration: main threads drafted by the local skill and AI follow-ups. Goal: warm, lightly enthusiastic, never cringe. Research of 2026-10-31.

## Voice

- ElevenLabs voice "agu narrator v0" (`ELEVENLABS_VOICE_ID`) on `eleven_v4`, stability 0.65, similarity boost 0.75, chosen from take `round3-c2-tags-s065` on 2026-10-31. The build and the worker share this config (`NARRATOR` in `src/tts/elevenlabs.ts`).
- Medium enthusiasm, not hype. Energy at the hook and at one or two real payoffs; calmer on dense technical parts.
- A friend talking to one person. Never an announcer or a salesperson.

## Script

- Write the way you talk: short sentences, concrete facts. The interesting fact carries the excitement.
- No hype words: amazing, incredible, game-changer, mind-blowing, insane.
- No CAPS for emphasis.
- At most one exclamation mark per part, unless the augio sets `style.maxExclamations` in `augio.json` to an integer from 0 to 32. End statements with a period, so the voice does not rise at the end of every sentence.
- A beat before a key point is an ellipsis or a sentence break, not an effect.
- Emotion must match the content: no cheerfulness on a warning or a failure.

## Audio tags

- Write a tag in angle brackets: `<warmly>`, `<lightly amused>`. Square brackets are scene markers (`[a]`), so never write `[warmly]` yourself. The build sends `<warmly>` to the voice as `[warmly]`.
- A tag is lowercase words, spaces, commas and hyphens. Put it before the sentence it colours; a marker may sit on either side of it and still lines up with the next spoken word.
- Safe: `<warmly>`, `<curious>`, `<thoughtful>`, `<lightly amused>`, or a short description of at most 6 words such as `<warm, conversational tone, faint amusement>`.
- Add a tag only where the tone really changes. At most two compatible tags in a row.
- Rejected: anything with laugh, chuckle, giggle, woo, mischievous, shout, scream or sarcastic. Posed emotion that listeners hear as fake. `<excited>` at most once per part, at the real payoff.
- Tags get word timings from the API but are not spoken; captions and marker times drop them.

## Checks

Scene validation (`lintNarration` in `src/scene/style.ts`) rejects a part that breaks these rules: a tag outside the list above, a word of two or more capitals outside a `{written|spoken}` pair (except known acronyms such as API, CLI, MCP, URL), more exclamation marks than the augio allows, or a hype word. The allowance is `style.maxExclamations` in `augio.json` when that is an integer from 0 to 32, and 1 when the field is omitted. `npm run thread:check`, the local build and publish all read it. AI follow-ups stay on the house limit of one: their system prompt is fixed.

## Sources

Juslin et al. 2017 (posed vs spontaneous vocal emotion), Lima et al. 2021 (laughter authenticity), Fish, Rothermich & Pell 2017 (sincerity in voice), Liew et al. 2020/2023 and Beege et al. (enthusiastic narrators and learning), ElevenLabs prompting docs, Vice and Dazed on "YouTube voice".
