# Generated code runs only in the server sandbox

Date: 2026-10-31, extended 2026-11-18 · Status: accepted

Code the follow-up agent writes runs only in a QuickJS sandbox inside the Worker (`src/agent/sandbox.ts`): no network,
no secrets, a memory limit and an instruction budget, and its output must pass scene validation. Since 2026-11-29 a
script can read the follow-up's file tree through a frozen `files` object (`list`, `read`), and `grep` runs its regular
expression inside the same sandbox (0007); neither can write. Nothing generated runs
in the viewer's browser; the player only draws validated scenes. Generated scenes name colours and fonts by theme and
media by library name, never by URL, because a free URL becomes a tracking beacon, and a part holds at most
`MAX_ELEMENTS` elements (`src/scene/validate.ts`). Decided
in `docs/spec.md` ("Follow-ups"), extended to expanders as q33 and q36 in `docs/handoff-augio-mvp.md`, and kept as an
anti-goal for creator uploads in `docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md`.

## Consequences

- A new scene feature needs a validator rule before the agent or a creator may use it.
- Follow-ups still cannot import photos or new footage. They can place photos already in the augio's library and, since
  2026-11-29, show one recording the creator opened to follow-ups, cut by `from` and `to` and validated like any clip.
