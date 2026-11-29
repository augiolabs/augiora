# A stack element lays out words and code; compile expands it

Date: 2026-11-29 · Status: accepted

Follow-up parts on the PR preview were right but looked poor. The cheap model placed every text and code panel by
coordinates, in small type, in the top quarter of the board, and left the middle empty. Rules on coordinates would
only tell it what it did wrong. So a `stack` element takes the coordinates away. The author lists items (a big
number, a title, lines, notes, a pill, a code panel), and `src/scene/stack.ts` places them down a 960 x 1400 column
at fixed sizes, a little above the middle. This is the same move the diagram made for boxes.

A stack is expanded into text, pill and code elements when a part is compiled, not drawn by the player. Validation
checks those elements under each item's path. Code items get the same grounding as code panels, in `submit_draft`
and in `npm run thread:check`. Stored parts, the player and the reader context never see a stack, so old players and
stored follow-ups keep working, and dropping the element later only touches authoring.

In the first live run on the PR preview, the model used stacks for its words, but all three answers still placed a
code panel by hand at the top of the board. So in a follow-up, `submit_draft` refuses a code element outside a stack.
Creator threads may still place one by hand.

**Alternatives**: rules on hand-placed text (minimum sizes, use the full height), which still leave layout to the
model; or a stack the player lays out at draw time with real font metrics, which would put a new element type into
every stored part and player.

**Consequences**: wrapping uses the validator's width estimate (0.5 of the size per character, 0.56 bold, one constant
in `stack.ts`), so a wrapped line always passes it, and it evens out the lines of a block. A creator theme with a much
wider font could still overflow, as hand-placed text can. A stack fills its scene, so it never overlaps hand-placed
elements.
