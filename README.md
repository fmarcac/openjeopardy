# Jeopardy!

A party-game replica of the show: the board goes on the television, the host
runs it from a laptop, and everyone else buzzes in from their phone.

```
npm install
npm run game
```

That builds once and serves the built files. It prints three addresses: put the
first on the big screen, open the second on whatever the host is holding, and
let everyone else scan the QR code on the board.

**Use `npm run game` to actually play.** `npm run dev` is the Vite dev server -
it watches the source and reloads the page when a file changes, which is exactly
what you do not want happening to a television in the middle of Double
Jeopardy!. The built server has no watcher and no build tooling in it; nothing
restarts on its own, and Ctrl-C stops it cleanly.

| Where   | What it is                                                           |
| ------- | -------------------------------------------------------------------- |
| `/`     | The board. Full screen, no scrolling, meant to be read from a sofa.  |
| `/host` | The cockpit: answers, judging, scores, and the Daily Doubles marked. |
| `/buzz` | A player's buzzer. Join by QR or by typing the address.              |

Everything runs on one port, so a phone only ever needs one URL. Players have to
be on the same network as the host machine.

## Playing

The game opens the way the show does: a title card, then the categories read
out **one at a time**, each lit on the board while the host says something about
it. The cockpit shows what is in the category being read, so there is something
to say. <kbd>space</kbd> moves to the next one, or skip the rest.

The host then picks a clue, reads it aloud, and opens the buzzers -
<kbd>space</kbd> does that too, then <kbd>y</kbd> and <kbd>n</kbd> rule on the
answer. Players seated at the board machine can be given a keyboard key instead
of a phone, and both kinds play in the same game.

## Trying it out on your own

**Test mode**, on the host screen, fills the room with four simulated players
and deals the demo board. They ring in, wager on Daily Doubles, and write a
Final Jeopardy! response - everything a player does, and nothing a host does, so
judging and picking stay yours to exercise.

They buzz through the same arbitration a phone does, each with its own reaction
time, so the photo finish and the `+0.31s` margins on the host screen are real.
The board wears a **Test mode** badge throughout: a room full of bots should
never be mistakable for a room full of people.

## Light and dark

The cockpit and the phone follow the system theme, and the host can pin either
from the rail. The board is always dark - it is a television.

Colours that carry meaning don't flip: the buzzer going gold, a score going red,
a ruling going green are read from across a room in peripheral vision, and they
look the same in both themes. Only the chrome changes.

Calling for buzzers starts a two-second count-in before they go live, shown on
the board and on every phone, so nobody has to guess the moment from the host's
body language. <kbd>space</kbd> again skips it. Players then have **10 seconds to
ring in** and **25 seconds to answer**, both counted down on the clue screen as a
number and a draining bar.

Whoever picks next is named on the board between clues. The player who opens the
game is drawn at random.

The show's rules are enforced: scores go negative, a Daily Double may be wagered
up to the greater of your score and the top value on the board, only players in
the black play Final Jeopardy!, and a wager there cannot exceed your score. The
host can override any score at any time, because rulings get reversed.

**Buzzing in, and what happens after.** Everybody who rings in is queued in the
order they actually pressed. If the fastest player misses, the clue goes
straight to whoever was next in that queue - a player who was forty milliseconds
behind has already earned the next go, and making them race again from a
standing start throws that away. Only once everyone from the original race has
missed do the buzzers reopen, with the same count-in, to the players who never
rang in. Nobody answers the same clue twice.

**Keeping the board.** Answering correctly wins you the pick, as on the show.
Getting _your own pick_ wrong loses it: the next pick goes to another player,
drawn at random. Without that, one player on a cold streak can hold the board
for a whole column while everybody else watches.

Everyone's buzz time appears over their podium in milliseconds as they ring in,
fastest marked, and the standing (`1st`, `2nd`…) sits in the corner of every
lectern and on every phone.

Two details are deliberately not the show's:

- **The 25-second answer clock is advisory.** It runs and it turns red, but it
  never docks anyone automatically - the ruling stays the host's. Auto-
  penalising a player because the host was mid-sentence is worse than a slightly
  generous clock.
- **The buzz winner is decided ~150ms after the first buzz lands**, not on first
  packet. Every device syncs its clock against the server and reports _when the
  button was pressed_, so the player with the strongest wifi doesn't win the
  ties. The host screen shows the margin (`+0.31s`).

## The question bank

**No question bank ships with this repository.** The clue set that was written
for it is not published, so what you get is the machinery and one reference game.

`games/demo.json` is that reference game. It is enough to run a full session out
of the box: `npm run game`, open the board, and play it.

Beyond that, the host screen has **Generate a quiz**, which deals a fresh board
out of a bank you build yourself. Write category files into `questions/raw/` and
merge them:

```
npx tsx scripts/build-bank.ts              # merge questions/raw/*.json into the bank
npx tsx scripts/generate-game.ts           # preview a board in the terminal
npx tsx scripts/generate-game.ts --out kviz.json --record
```

A raw category file is a list of categories, each with five clues ordered easiest
to hardest:

```json
{
  "version": 1,
  "categories": [
    {
      "id": "world-capitals",
      "name": "WORLD CAPITALS",
      "tags": ["geography"],
      "clues": [
        { "id": "world-capitals-0001", "clue": "The capital of Japan, on Honshu.", "answer": "What is Tokyo?", "level": 1 }
      ]
    }
  ]
}
```

The rule the bank enforces is: **a question never comes up twice.** A _category_
may well come back, and a good category deserves a second outing, but when it
does it brings five questions your group has not seen. `questions/ledger.json`
records what has been played, and it is only written once a game actually starts,
so the host can hit Generate repeatedly to shop for a board without burning the
bank. The host screen shows how many more games the bank can still deal.

With no bank present, Generate is unavailable and the host loads a game file
instead. Nothing errors.

### Fact-checking

Questions written from memory contain errors, so the bank tracks which of its
clues have actually been checked. Only `verified` clues get dealt, unless nothing
has been verified yet, in which case the game falls back to the raw bank rather
than refusing to start. It never claims a question was checked when it wasn't.

```
npx tsx scripts/split-for-verify.ts        # break the bank into batches
#   ... run two independent reviewers over questions/verify/batch-*.json ...
npx tsx scripts/apply-verdicts.ts          # fold the verdicts back in
```

`scripts/cross-check.ts` compares two reviewers and reports only where they
disagree, which is where a human has to look. `apply-verdicts` prints the
measured error rate and writes every rejected claim to `questions/rejected.json`.
Anything unchecked, doubted or refuted stays undealable: silence counts as
failure.

## Writing your own game

Drop a JSON file onto the host screen. If it's malformed you get told which clue
is wrong and why, not just "invalid".

```json
{
  "title": "Pub Quiz Night",
  "author": "optional",
  "rounds": [
    {
      "name": "optional - defaults to Jeopardy! then Double Jeopardy!",
      "categories": [
        {
          "name": "WORLD CAPITALS",
          "clues": [
            {
              "clue": "A 324-metre iron tower has loomed over this capital since 1889",
              "answer": "What is Paris?",
              "dailyDouble": true,
              "value": 400,
              "image": "https://example.com/tower.jpg",
              "audio": "data:audio/wav;base64,…"
            }
          ]
        }
      ]
    }
  ],
  "final": {
    "category": "ISLANDS",
    "clue": "The only one of the ten largest islands that is a single sovereign nation",
    "answer": "What is Madagascar?"
  }
}
```

**Rules the validator enforces**

- One or two rounds. Two to six categories per round, three to five clues each.
- Every category in a round must be the same height - a ragged board has holes.
- `final` is required.
- Unknown fields are rejected rather than ignored, so `"question"` instead of
  `"clue"` is an error you find at load time rather than mid-game.

**Everything optional**

- `value` - otherwise derived from the row: $200…$1000, doubled in round two.
- `dailyDouble` - put as many as you like anywhere. The host screen marks them
  with a ★ so they can set the room up; nobody else can see that screen.
- `image` / `audio` - an http(s) URL or a `data:` URI. See
  `games/media-sample.json`, which has both inlined so it works with no network.

Two games ship with the project, both loadable from the host screen:
`games/demo.json` (a full 61-clue general knowledge game) and
`games/media-sample.json` (short, demonstrates picture and audio clues).

## Development

```
npm test          # rules, schema, DOM, and a socket-level integration suite
npm run build     # typecheck + bundle
npm run serve     # serve the build with no dev tooling in the room
```

The interesting logic is deliberately separated from the plumbing:

- `src/shared/rules.ts` - the entire game as a pure reducer. No network, no DOM,
  no clock. Every rule worth arguing about on game night is in this one file and
  is tested without a browser.
- `src/shared/views.ts` - what each surface is allowed to see. Phones never
  receive clue text or answers; the board gets the answer only once it's
  revealed. There's a test that greps everything a player's device was ever sent
  for the answer key.
- `server/room.ts` - sockets, timers, and permissions. Decides _when_ to
  dispatch and _who_ may, and does no rule reasoning of its own.
- `src/client/` - the primitives all three surfaces share: `mountSurface`, the
  element builder, the rAF ticker, and the socket. Each surface is then a thin
  `main.ts` plus its own `scenes/` or `panes/`.

Only `/buzz` is designed mobile-first; it is the only surface held in a hand.
The board and the cockpit are laptop-first and carry a narrow-screen fallback.

## Sound

Two sources, in this order:

1. **Recordings** in `public/audio/` - the theme, the time-up sting, the
   right/wrong cues and the Daily Double.
2. **Synthesis**, for everything else and for anything in (1) whose file is
   missing.

The theme plays in the two places the room sits and waits: the 25 seconds after
somebody rings in, and the 30 seconds of Final Jeopardy!, which now has a
visible clock on the board and on every phone. The buzz-in cue only ever fires
for the player who actually won the race - a press before the buzzers are live
never reaches the server, so no amount of thumbing during the count-in makes a
sound.

**Every audio file is optional.** Delete `public/audio/` and the game still
plays: it falls back to the synthesized cues it shipped with, including an
original 30-second waltz written to do the same job as the show's think music.
Those synthesized cues are the only sounds here that are unambiguously ours to
distribute.

> **The recordings are not.** They are the broadcast's. That is fine in a living
> room and is not fine on a public URL - do not make this repository public or
> deploy it anywhere reachable with `public/audio/` in it. If you want to share
> the project, `git rm -r --cached public/audio` and add it to `.gitignore`;
> everything still works.

## A note on the name

_Jeopardy!_ is a trademark of Jeopardy Productions, Inc. This is an unaffiliated
clone built for playing at home. The look is an homage and the fonts are
lookalikes rather than the broadcast's licensed Swiss 911 and ITC Korinna. Worth
keeping that in mind before putting it on a public URL under that name.
