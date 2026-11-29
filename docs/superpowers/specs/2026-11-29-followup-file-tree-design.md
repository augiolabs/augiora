# The follow-up agent reads a file tree (design)

2026-11-29. The owner approved the direction in conversation the same day ("you can implement"); the decisions below are the builder's and await the owner's review in the PR. Closes #1 in slice 1.

## Intent and why

A follow-up should be able to answer from more than a few markdown notes: a whole codebase, docs, the thread itself,
and later the creator's recordings. Today the agent gets `curated/*.md` only (200,000 bytes in all), reads a note whole
with `read_curated`, and the whole text then rides in every later turn. It also does not know where the reader paused
or what they asked before (#1).

The agent should read the way a coding agent does: find files, search them, read a range, and hand long files to the
sandbox instead of its context. The creator's local skills (augio-skills) should learn the current rules from prod
instead of a local augiora checkout.

## Goals

- One read-only file tree per version: `notes/` (the creator's notes), `thread/` (each main part's narration and
  on-screen text) and, from slice 2, `knowledge/` (any uploaded text: code, docs).
- Tools shaped like a coding agent's: `list_files`, `read_file` (a range of numbered lines), `grep` (a regular
  expression across files) and `run_script` with read-only file access.
- The reader's position and earlier follow-ups in the first model call (#1).
- A creator uploads a codebase as one knowledge bundle per version.
- Prod publishes its rules as data, checks a file the way publish would, and reports what is live.

## Non-goals

- Vector search or embeddings. Search plus ranged reads is what was asked for and behaves predictably.
- Clips in follow-ups, quotes with the creator's voice, and better board drawing. Those are later phases (below).
- Changes to augio-skills. The skills will use the new endpoints in their own repo.

## Anti-goals

- A follow-up that shows a secret the creator uploaded by mistake.
- A reader seeing another reader's questions.
- A run that costs more than `AGU_MAX_RUN_USD` because a file was large.

## Approaches considered

| | What | Trades off |
|---|---|---|
| **Chosen** | One read-only tree in memory, ranged tools, search inside QuickJS | Simple and predictable; the corpus must fit in a Worker's memory (cap below) |
| B | Index files in D1 full-text search (FTS5) | Scales past memory, but needs a migration, an indexer at publish and a query language the model must learn |
| C | Embeddings in Vectorize | Finds meaning, not words; a new paid service, opaque results, and code questions are mostly about names |

## Decisions

1. **Tree layout.** `notes/<id>.md` from `curated/*.md`; `thread/part-N.md` built from the version's `feed.json`
   (title, narration joined from the captions, on-screen text with times); `knowledge/<path>` from the bundle (slice 2).
   The first message lists every path under `notes/` and `thread/` and a count for `knowledge/`.
2. **Tools.** `read_curated` is removed.
   - `list_files(glob)`: at most 200 paths with their line counts.
   - `read_file(path, offset, limit)`: numbered lines, at most 300 lines or 20,000 characters per call, each line
     cut at 500 characters.
   - `grep(pattern, glob, ignore_case)`: a JavaScript regular expression, at most 50 matches, each line cut at 200
     characters. It runs inside QuickJS, so a runaway pattern stops at the tick budget; matches found before the stop
     are kept and the result says it stopped.
   - `run_script(code)` gets `files.list(glob)` and `files.read(path)`. Still no network and no writes.
   - `review_draft` is removed (owner's decision after the live run, 2026-11-29). `submit_draft` checks the scene and
     that every code line on screen appears in a file (trimmed; a line may be cut with "…"); `finish` takes the last
     draft and needs the last submit to have passed, and may come in the same turn.
3. **Caps.** Model calls 12 → 20, not yet measured on a live run; `AGU_MAX_RUN_USD` ($0.05) stays the real limit.
   At most 20 greps per run. Scripts (5), searches (1) and tool calls per turn (8) are unchanged.
4. **Reader context.** A second DATA block, `reader`, in the first message, built in its own Workflow step so a replay
   sees the same text:
   - `position`: the part (main or this session's follow-up), the second, and what was being said around it. The
     part number from the player is untrusted: a number past the main thread maps to this session's follow-ups, and
     anything else is dropped.
   - `earlier`: this session's last 5 questions, each with its answer's title and narration (at most 1,000
     characters) or its refusal.
   - Only for augio questions. Legacy single-augio questions all share an empty session id, so they get neither.
5. **Knowledge bundle (slice 2).** `knowledge.json` at the version root: `{ "format": 1, "files": [{ "path", "text" }] }`.
   - Caps: 10 MB of text, 5,000 files, 1 MB per file. Measured: augiora itself is 259 text files and 1.46 MB, and a
     regex search over all of it costs about 30 of the 10,000 sandbox ticks (60 ms). 10 MB rather than 20 MB keeps
     a parsed bundle, its cache and a 32 MB QuickJS heap (16 MB before, raised so a script can hold a 1 MB file) inside a Worker's 128 MB.
   - Path rule of its own: relative, `/`-separated, no `..` or empty segments, at most 300 characters. Upper case and
     dot files are allowed (`README.md`, `.github/workflows/main.yml`).
   - Refused names: `.env` and `.env.*` (not `.example`, `.sample`, `.template`, `.dist`), `*.pem`, `*.key`, SSH
     private keys, `.dev.vars`. Refused text: private key blocks and the narrow token shapes of AWS, GitHub, Slack,
     Google and Stripe. Each refusal names the path and line. The CLI leaves files with refused names out (and names
     them), so a repository copy with a local `.env` still packs; a token inside a file stops it.
   - Never served to browsers. Loaded lazily inside a tool step, never returned from a step (the 900,000-byte step
     limit), and cached per isolate with a 32 MB total.
   - The CLI packs `<augio>/knowledge/**` with the same validator before any upload.
6. **Contract, check and state (slice 3).**
   - `GET /api/contract`, public: the rules the Worker enforces today, built from the same constants (file types and
     caps, notes and knowledge caps, theme font menu and contrast floors, follow-up tools and element types). It has a
     `contract` number that changes when a rule does.
   - `POST /api/creator/check` with a read token: runs publish's validator on one file (`knowledge.json`,
     `augio.json`) and returns the errors publish would.
   - `GET /api/creator/augios/<slug>/state` with a read token: the live version and what it holds (notes, knowledge
     files and bytes, clips, photos). Filtered by `creator_id`.
   - No clip metadata schema yet: the contract only states rules the Worker enforces.
7. **Records.** ADR 0007 for the tree; ADR 0002 (caps) and 0003 (the sandbox reads files) are amended.

## Slices (one branch each, stacked)

1. Tree, reading tools and reader context over the notes and thread that exist today. No upload change.
2. Knowledge bundle: shared validator, publish, CLI, lazy loading.
3. Contract, check and state endpoints.

## Later phases (not in this design)

- Clips in follow-ups (#5): the whole clip library in each version, a timeline per recording written by the
  creator's skills, silent clips under the AI voice with a start and an end.
- Quotes (#14): a recording with speech plays with its own sound while the AI voice is silent; cuts on sentence
  boundaries, at normal speed, labelled, opt-in per clip.
- Board drawing: code views, layouts and motion, as its own project.

## Left to the builder

- The markdown shape of `thread/part-N.md`.
- Error wording of the tools, as long as each error says how to recover.
