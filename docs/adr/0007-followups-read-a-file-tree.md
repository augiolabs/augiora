# Follow-ups read a file tree with ranged tools, not an index

Date: 2026-11-29 · Status: accepted

The follow-up agent answers from one read-only file tree per question (`src/agent/tree.ts`): `notes/` (the version's
notes), `thread/` (each main part's narration and on-screen text, built from `feed.json`) and `knowledge/` (uploaded
text such as a codebase). It reads the way a coding agent does: `list_files`, `read_file` for at most 300 numbered lines,
`grep` with a regular expression, and `run_script` with read-only `files.list` and `files.read`. The tree is held in
memory; `grep` runs inside the QuickJS sandbox (0003), so a runaway pattern stops at the tick budget instead of hanging
the Worker. A regex search over all of augiora's 1.46 MB of text costs about 30 of the 10,000 ticks. Decided in
`docs/superpowers/specs/2026-11-29-followup-file-tree-design.md`.

## Alternatives

- Full-text search in D1 (FTS5): scales past a Worker's memory, but needs a migration, an indexer at publish and a query
  syntax the model must learn.
- Embeddings in Vectorize: finds meaning rather than words, but adds a paid service and opaque results, and questions
  about code are mostly about names.

## Consequences

- A version's text must fit in a Worker's memory; the knowledge bundle carries its own cap.
- Large text never goes through a Workflow step result (900,000 bytes): tools return ranges, and only their output is
  cached.
- Reading a file whole is the sandbox's job, not the model's, so a long file does not ride in every later turn.
