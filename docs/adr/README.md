# Architecture decision records

One file per decision: `NNNN-<slug>.md`, numbered in order. A record says what was decided and why, in a paragraph or
two, and points to the document where the decision was made.

Write one only when all three hold:

1. **Hard to reverse**: changing course later costs real work.
2. **Surprising without context**: a future reader would wonder why it is done this way, or would "fix" it.
3. **A real trade-off**: there were genuine alternatives.

Format: a `# Title`, a `Date · Status` line (`accepted`, `superseded by NNNN`), the decision and its reason, and only when
they add something, `Alternatives` and `Consequences`. A decision that changes gets a new record that supersedes the old
one; the old one stays, with its status updated.

Product rules and open questions stay in `docs/spec.md`; these records hold the architecture behind them.
