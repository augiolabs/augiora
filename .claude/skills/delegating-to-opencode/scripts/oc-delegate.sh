#!/usr/bin/env bash
# Delegate one task to an opencode v2 agent, headless, auto-approving tools.
# Usage: bash oc-delegate.sh <model> <brief-file> <mode> [extra `opencode run` flags...]
#   model  provider/model[#variant], e.g. opencode-go/glm-5.3 or opencode-go/deepseek-v4-pro#high
#   brief  markdown task brief (see SKILL.md "Brief contract"); its first line becomes the session title
#   mode   wt   -> new isolated git worktree (detached HEAD under ~/.local/share/opencode/worktree/)
#          here -> current directory, read-only: edit and shell tools are denied (private server, config override)
# Prints: session id, worktree path (wt mode), changed files, error events, final assistant text.
# The raw JSON event stream is saved next to the brief as <brief>.events.jsonl.
set -uo pipefail

model="${1:?model required}"; brief="${2:?brief file required}"; mode="${3:?mode required: wt|here}"
shift 3
[ -f "$brief" ] || { echo "brief not found: $brief" >&2; exit 2; }
log="${brief%.*}.events.jsonl"

args=(run --model "$model" --format json --archived --auto --file "$brief"
      --title "delegate: $(head -1 "$brief" | sed 's/^#* *//' | cut -c1-60)")
case "$mode" in
  wt)   args+=(--worktree) ;;
  here) args+=(--standalone)
        export OPENCODE_CONFIG_CONTENT='{"permissions":[{"action":"*","resource":"*","effect":"allow"},{"action":"edit","resource":"*","effect":"deny"},{"action":"shell","resource":"*","effect":"deny"}]}' ;;
  *)    echo "mode must be wt or here" >&2; exit 2 ;;
esac

before=$(git worktree list --porcelain 2>/dev/null | grep '^worktree ' || true)
opencode "${args[@]}" "$@" \
  "Do the task in the attached brief. Run its Done-when checks, then end with exactly the Report it asks for." \
  > "$log" 2> "${log%.jsonl}.stderr"
status=$?
after=$(git worktree list --porcelain 2>/dev/null | grep '^worktree ' || true)
wt=$(comm -13 <(echo "$before" | sort) <(echo "$after" | sort) | sed 's/^worktree //' | head -1)

echo "exit: $status   events: $log"
node -e '
const fs=require("fs");const lines=fs.readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean);
let sid,lastMsg,texts=[],errs=[],tools={},tok={in:0,out:0};
for(const l of lines){let e;try{e=JSON.parse(l)}catch{continue}
  sid??=e.sessionID;
  if(e.type==="error")errs.push(JSON.stringify(e.error));
  if(e.type==="text"&&e.part?.text){if(e.part.messageID!==lastMsg){texts=[];lastMsg=e.part.messageID}texts.push(e.part.text)}
  if(e.part?.tool)tools[e.part.tool]=(tools[e.part.tool]||0)+1;
  if(e.type==="step_finish"&&e.part?.tokens){tok.in+=e.part.tokens.input||0;tok.out+=e.part.tokens.output||0}}
console.log("session:",sid??"?");
console.log("tools:",JSON.stringify(tools),"tokens:",JSON.stringify(tok));
if(errs.length)console.log("ERRORS:\n  "+errs.join("\n  "));
console.log("--- final text ---\n"+(texts.join("\n")||"(none)"));
' "$log"
if [ -n "$wt" ]; then
  echo "--- worktree: $wt"
  git -C "$wt" status --short
fi
exit "$status"
