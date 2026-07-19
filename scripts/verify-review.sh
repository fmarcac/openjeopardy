#!/usr/bin/env bash
#
# Runs ReviewerB over the fact-check batches as an independent second opinion.
#
# The ReviewerA workflow writes verdict-NNN.json; this writes verdict-reviewerB-NNN.json
# for the same batches. Two models checking the same claims separately is worth
# far more than one checking twice: where they disagree is exactly where a claim
# is shaky, and `scripts/cross-check.ts` only trusts a claim both of them pass.
#
#   scripts/verify-reviewerB.sh [parallelism]
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERIFY_DIR="$ROOT/questions/verify"
PARALLEL="${1:-4}"
MODEL="${REVIEWER_B_MODEL:-default}"
# Dated at run time: a checker told the wrong date will pass stale claims.
TODAY="$(date +"%-d %B %Y")"

if ! command -v reviewerB >/dev/null; then
  echo "reviewerB is not on PATH" >&2
  exit 1
fi

# ReviewerB can read anything in its working directory, and it will: a previous run
# was caught reading ReviewerA's completed verdicts for the batch it was checking.
# Two models that can see each other's answers are one model with extra steps.
STRAY=$(find "$VERIFY_DIR" -name 'verdict-[0-9]*.json' -o -name 'archive' -type d 2>/dev/null)
if [ -n "$STRAY" ]; then
  echo "Refusing to run: the other checker's verdicts are visible to ReviewerB." >&2
  echo "$STRAY" >&2
  echo "Move them out of $VERIFY_DIR first (ReviewerA's belong in questions/verdicts-reviewerA/)." >&2
  exit 1
fi

mapfile -t BATCHES < <(find "$VERIFY_DIR" -name 'batch-*.json' -printf '%f\n' | sort)
if [ "${#BATCHES[@]}" -eq 0 ]; then
  echo "No batches in $VERIFY_DIR - run scripts/split-for-verify.ts first" >&2
  exit 1
fi

echo "Checking ${#BATCHES[@]} batches with $MODEL (xhigh), $PARALLEL at a time"

check_one() {
  local file="$1"
  local id="${file#batch-}"
  id="${id%.json}"
  local out="$VERIFY_DIR/verdict-reviewerB-$id.json"

  if [ -s "$out" ]; then
    echo "  [$id] already done, skipping"
    return 0
  fi

  local prompt
  prompt=$(cat <<PROMPT
You are fact-checking trivia questions for a quiz game. Be strict and sceptical: a wrong question ruins a game night, so letting a doubtful claim through is worse than rejecting a sound one.

Read questions/verify/$file. It holds up to 40 claims, each with an "id", a "category", a "clue" (a Croatian statement) and an "answer" (the expected response, in Croatian question form).

For each claim decide whether the clue is factually true AND the answer is the correct, unambiguous response.

Today is $TODAY. A claim must be true AS OF TODAY, not merely true when written. Use web search for anything involving a date, a number, a superlative, a record, a "first", a person's role or title, or anything that could have changed - and for anything you are less than certain about. Settled textbook material (chemical symbols, mythology, who wrote which classic, basic geometry) you may judge from knowledge.

Verdicts:
  "correct"   - true today, answer right and unambiguous
  "incorrect" - clue false, answer wrong, or another answer fits equally well
  "outdated"  - true once, not true as of $TODAY
  "unsure"    - could not confirm; use freely, far better than guessing "correct"

Judge the FACT, not the Croatian. Never mark something incorrect over phrasing or style.

Write your answer to questions/verify/verdict-reviewerB-$id.json and nothing else, in exactly this shape:

{
  "batch": $((10#$id)),
  "verdicts": [
    { "id": "<claim id copied exactly>", "verdict": "correct" },
    { "id": "<id>", "verdict": "incorrect", "note": "Zagreb is on the Sava, not the Danube." }
  ]
}

One entry for EVERY claim, using the id exactly as given. Notes in English, short, only on non-correct verdicts. The file must contain nothing but that JSON.
PROMPT
)

  echo "  [$id] checking..."
  if reviewerB exec "$prompt" \
      -m "$MODEL" \
      -c model_reasoning_effort=xhigh \
      -c web_search=live \
      --cd "$ROOT" \
      --skip-git-repo-check \
      -s workspace-write \
      --dangerously-bypass-approvals-and-sandbox \
      >"$VERIFY_DIR/reviewerB-$id.log" 2>&1; then
    if [ -s "$out" ]; then
      echo "  [$id] done"
    else
      echo "  [$id] FINISHED BUT WROTE NOTHING (see reviewerB-$id.log)"
    fi
  else
    echo "  [$id] FAILED (see reviewerB-$id.log)"
  fi
}

export -f check_one
export VERIFY_DIR ROOT MODEL TODAY

printf '%s\n' "${BATCHES[@]}" | xargs -P "$PARALLEL" -I{} bash -c 'check_one "$@"' _ {}

done_count=$(find "$VERIFY_DIR" -name 'verdict-reviewerB-*.json' -size +0 | wc -l)
echo "ReviewerB verdicts written: $done_count/${#BATCHES[@]}"
