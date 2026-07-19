/** The end of the game: the round card, Final Jeopardy!, and the scores. */

import { h } from "../../client/dom.js";
import { money } from "../../client/format.js";
import {
  dailyDoubleWagerBounds,
  finalWagerBounds,
} from "../../shared/rules.js";
import type { ClientView } from "../../shared/views.js";
import { allWagersIn, isReadingWritten } from "../selectors.js";
import {
  carryOn,
  actions,
  answerBox,
  button,
  eyebrow,
  hint,
  judgeButtons,
  stageHead,
  type Cockpit,
} from "../ui.js";

export function renderRoundEnd({ view, act }: Cockpit): HTMLElement {
  const more = view.roundIndex + 1 < view.roundCount;
  return h(
    "div",
    { class: "setup" },
    eyebrow("Round complete"),
    h("div", {
      class: "clue-read",
      text: more
        ? "That board is cleared. Double Jeopardy! is next."
        : "Both boards are cleared. Final Jeopardy! is next.",
    }),
    actions(
      more &&
        button({
          text: "Start the next round",
          primary: carryOn(view),
          onClick: () => act({ type: "nextRound" }),
        }),
      button({
        text: "Go to Final Jeopardy!",
        primary: !more,
        onClick: () => act({ type: "startFinal" }),
      }),
    ),
  );
}

/** A line per player in the field: what we are still waiting on. */
function waitingOn(
  field: readonly ClientView["players"][number][],
  describe: (player: ClientView["players"][number]) => string,
): HTMLElement {
  return h(
    "div",
    { class: "wager-list" },
    ...field.map((player) => hint(describe(player))),
  );
}

/**
 * The most a player may actually bet, by the same rule the reducer applies.
 *
 * Not their score. On a Daily Double the ceiling is the *higher* of their score
 * and the board's top value - which is the real rule, and the whole reason
 * somebody on $400 can bet $600 - so printing their score beside the wager read
 * as a bug in the game when it was a bug in the label. Computed from the same
 * two functions the reducer clamps with, so the two can never disagree.
 */
function wagerCeiling(view: ClientView, score: number): number {
  if (view.written?.kind === "final") return finalWagerBounds(score).max;
  const values = (view.board?.categories ?? []).flatMap((category) =>
    category.tiles.map((tile) => tile.value),
  );
  return dailyDoubleWagerBounds(score, Math.max(0, ...values)).max;
}

/** A wager the host types on somebody's behalf. Enter submits, same as a phone. */
function wagerEntry(
  name: string,
  submit: (amount: number) => void,
): HTMLElement {
  const amount = h("input", {
    class: "input",
    type: "number",
    placeholder: `Wager for ${name}`,
    min: "0",
  });
  const send = () => {
    const value = Number(amount.value);
    if (Number.isFinite(value) && amount.value !== "") submit(value);
  };
  amount.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Enter") send();
  });
  return h(
    "div",
    { class: "wager-entry" },
    amount,
    button({ text: "Set", onClick: send }),
  );
}

/**
 * The cockpit for a written round - Final Jeopardy!, or a Daily Double.
 *
 * One pane for both, because they are one round with two names. The only things
 * that vary are the eyebrow, and where the host goes when it is over: Final
 * ends at the podium, a Daily Double hands the board back.
 */
export function renderWritten(cockpit: Cockpit): HTMLElement {
  const { view, act } = cockpit;
  const written = view.written;
  if (!written) return h("div");

  const isDaily = written.kind === "dailyDouble";
  const field = view.players.filter((player) =>
    written.revealOrder.includes(player.id),
  );
  const container = h(
    "div",
    { class: "setup setup--fill" },
    stageHead(
      written.category,
      isDaily ? `Daily Double - ${money(written.value ?? 0)}` : "Final",
    ),
  );

  // --- Buying in ------------------------------------------------------------
  if (view.phase === "dailyDoubleBuzz") {
    container.append(
      eyebrow(`Buying in - ${field.length} so far`),
      hint(
        "Anyone can ring in to play this one. Whoever is in wagers blind and writes an answer.",
      ),
      waitingOn(field, (player) => `${player.name} - in`),
      actions(
        /*
         * While the count-in runs, the only thing to carry on to is cutting it
         * short. Offering "Close buy-in" here - which is what used to be
         * highlighted - freezes the field to whoever picked the square and
         * locks the room out of a window that has not opened yet.
         */
        view.buzzArming
          ? button({
              text: "Open now",
              primary: carryOn(view),
              onClick: () => act({ type: "openBuzzersNow" }),
            })
          : button({
              text: "Close buy-in",
              primary: carryOn(view),
              onClick: () => act({ type: "closeBuyIn" }),
            }),
      ),
    );
    return container;
  }

  // --- Wagering -------------------------------------------------------------
  if (view.phase === "finalWager" || view.phase === "dailyDoubleWager") {
    container.append(
      eyebrow("Wagers"),
      waitingOn(
        field,
        (player) =>
          `${player.name} - ${player.hasWagered ? money(player.wager ?? 0) : "still wagering"} (max ${money(wagerCeiling(view, player.score))})`,
      ),
      // A player without a phone in their hand - or one who would rather say it
      // out loud - still has to be able to wager. This is that door, and it is
      // per player because a written round asks the whole field at once.
      ...field
        .filter((player) => !player.hasWagered)
        .map((player) =>
          wagerEntry(player.name, (amount) =>
            act({ type: "setWagerFor", playerId: player.id, amount }),
          ),
        ),
      actions(
        button({
          text: "Reveal the clue",
          primary: carryOn(view),
          disabled: !allWagersIn(view),
          onClick: () => act({ type: "revealWrittenClue" }),
        }),
      ),
    );
    return container;
  }

  container.append(
    h("div", { class: "clue-read", text: written.text ?? "" }),
    answerBox("Correct response", written.answer ?? ""),
  );

  /*
   * --- Reading it out ------------------------------------------------------
   *
   * The clue is on the board and nobody may write yet. This is the written
   * round's "open the buzzers": the room has not heard the question, and
   * starting a clock the instant it appears means reading aloud over a bar the
   * room is already watching drain.
   *
   * The host owns it in auto mode too, for the same reason they own opening
   * the buzzers - a timer scaled to the length of a clue is a guess at reading
   * pace, and being wrong either talks over them or leaves everybody waiting.
   */
  if (isReadingWritten(view)) {
    container.append(
      eyebrow("Read it out"),
      hint(
        "Nobody can write until you start the clock. Take as long as the clue needs.",
      ),
      actions(
        button({
          text: "Start the clock",
          primary: true,
          onClick: () => act({ type: "startWriting" }),
        }),
      ),
    );
    return container;
  }

  // --- Writing --------------------------------------------------------------
  if (view.phase === "finalClue" || view.phase === "dailyDoubleClue") {
    container.append(
      waitingOn(
        field,
        (player) =>
          `${player.name} - ${player.hasResponded ? "locked in" : "still writing"}`,
      ),
      actions(
        button({
          text: "Start revealing",
          primary: carryOn(view),
          onClick: () => act({ type: "beginWrittenReveal" }),
        }),
      ),
    );
    return container;
  }

  // --- Revealing ------------------------------------------------------------
  const spotlight = view.players.find(
    (player) => player.id === written.spotlightPlayerId,
  );

  if (spotlight) {
    container.append(
      eyebrow(
        `Revealing ${written.revealCount + 1} of ${written.revealOrder.length}`,
      ),
      answerBox(
        `${spotlight.name} wrote`,
        spotlight.finalResponse || "(nothing)",
        `Wagered ${money(spotlight.wager ?? 0)}`,
      ),
      judgeButtons((correct) => act({ type: "judgeWritten", correct })),
    );
    return container;
  }

  /*
   * Everyone has been ruled on, and the board is showing the correct response.
   *
   * This beat only exists because the answer is no longer up during the reveal
   * - the room has just watched three people be right or wrong without being
   * told what the answer was, and this is where they find out.
   */
  container.append(
    eyebrow("The correct response is on the board"),
    waitingOn(
      field,
      (player) =>
        `${player.name} - ${player.writtenRuling ? "correct" : "wrong"}, ${money(player.score)}`,
    ),
    actions(
      button({
        // One click for a Daily Double: it goes straight back to the board
        // rather than stopping to show the same answer a second time.
        text: isDaily ? "Back to the board" : "Show the podium",
        primary: carryOn(view),
        onClick: () => act({ type: "finishWrittenReveal" }),
      }),
    ),
  );
  return container;
}

export function renderPodium({ view, act }: Cockpit): HTMLElement {
  const ranked = [...view.players].sort((a, b) => b.score - a.score);
  return h(
    "div",
    { class: "setup" },
    eyebrow("Final scores"),
    ...ranked.map((player) =>
      h("div", {
        class: "clue-read",
        text: `${player.name} - ${money(player.score)}`,
      }),
    ),
    actions(
      button({
        text: "Play again",
        primary: true,
        onClick: () => act({ type: "resetGame" }),
      }),
    ),
  );
}
