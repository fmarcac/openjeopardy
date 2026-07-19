/**
 * The host cockpit.
 *
 * Three columns, all visible at once: where we are on the board, what is live
 * right now and how to rule on it, and who is playing. The host never changes
 * mode or scrolls to find a control - under time pressure, hunting for a button
 * is the failure.
 *
 * The DOM is rebuilt only when the game state actually changes. Running clocks
 * are written by the shared ticker straight into text nodes, because rebuilding
 * a pane on every tick pulls buttons out from under the cursor mid-click.
 */

import "@fontsource/big-shoulders-display/700.css";
import "@fontsource/big-shoulders-display/800.css";
import "@fontsource/bitter/600.css";
import "@fontsource/bitter/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/600.css";
import "../styles/tokens.css";
import "./host.css";

import { Connection } from "../client/net.js";
import { Countdown, onTick } from "../client/clock.js";
import { h, money, playerColor, viewSignature } from "../client/dom.js";
import {
  ANSWER_WINDOW_MS,
  BUZZ_ARM_MS,
  BUZZ_WINDOW_MS,
  type HostAction,
} from "../shared/protocol.js";
import type { ClientView } from "../shared/views.js";
import demoGame from "../../games/demo.json";
import mediaGame from "../../games/media-sample.json";

const root = document.getElementById("app")!;

let view: ClientView | null = null;
let notice = "";
let builtSignature = "";
let stopTicker: (() => void) | null = null;

const connection = new Connection("host", {
  onView: (next) => {
    view = next;
    render();
  },
  onError: (message) => {
    notice = message;
    builtSignature = ""; // force a rebuild so the message actually appears
    render();
  },
});

const countdown = new Countdown(() => connection.serverNow());

const act = (action: HostAction): void => {
  if (notice) {
    notice = "";
    builtSignature = "";
  }
  connection.send({ type: "host", action });
};

// --- Keyboard shortcuts -----------------------------------------------------

const answering = () =>
  view?.players.find((player) => player.isAnswering) ?? null;
const judgeable = () => view?.phase === "clue" && answering() !== null;

/** The host's hands should not have to leave the keyboard mid-clue. */
window.addEventListener("keydown", (event) => {
  const current = view;
  if (!current) return;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA"))
    return;

  const handlers: Record<string, () => void> = {
    " ": () => {
      // Space is context-sensitive: whatever the obvious next beat is.
      if (current.phase === "clue" && current.buzzArming)
        act({ type: "openBuzzersNow" });
      else if (current.phase === "clue" && !current.buzzersOpen && !answering())
        act({ type: "openBuzzers" });
      else if (current.phase === "clueResolved") act({ type: "backToBoard" });
      else if (current.phase === "intro" || current.phase === "categoryReveal")
        act({ type: "advanceIntro" });
    },
    y: () => {
      if (judgeable()) act({ type: "judge", correct: true });
    },
    n: () => {
      if (judgeable()) act({ type: "judge", correct: false });
    },
    r: () => {
      if (current.phase === "clue") act({ type: "revealAnswer" });
    },
  };

  const handler = handlers[event.key.toLowerCase()] ?? handlers[event.key];
  if (handler) {
    event.preventDefault();
    handler();
  }
});

// --- Render -----------------------------------------------------------------

function render(): void {
  const current = view;
  if (!current) return;

  const signature = `${viewSignature(current as unknown as Record<string, unknown>)}|${notice}`;
  if (signature === builtSignature) return;
  builtSignature = signature;

  stopTicker?.();
  stopTicker = null;

  root.replaceChildren(
    renderRail(current),
    renderStage(current),
    renderPlayers(current),
  );
}

// --- Left rail --------------------------------------------------------------

function renderRail(current: ClientView): HTMLElement {
  const pane = h("div", { class: "pane" });

  if (current.board) {
    pane.append(
      h("div", { class: "eyebrow", text: "Board" }),
      renderMinimap(current),
      h("div", { class: "round-badge", text: current.board.roundName }),
    );
  }

  pane.append(
    h("div", { class: "eyebrow", text: "Room" }),
    h("div", { class: "room-code", text: current.roomCode }),
    h("div", { class: "hint", text: current.joinUrl }),
  );

  return pane;
}

function renderMinimap(current: ClientView): HTMLElement {
  const board = current.board!;
  const rows = board.categories[0]?.tiles.length ?? 5;
  const map = h("div", {
    class: "minimap",
    style: { gridTemplateColumns: `repeat(${board.categories.length}, 1fr)` },
  });

  // Row-major, so the grid reads the same way the board does.
  for (let row = 0; row < rows; row += 1) {
    for (const category of board.categories) {
      const tile = category.tiles[row];
      if (!tile) continue;
      map.append(
        h("div", {
          class: [
            "minimap__cell",
            tile.played ? "minimap__cell--played" : "",
            tile.dailyDouble && !tile.played ? "minimap__cell--dd" : "",
          ]
            .filter(Boolean)
            .join(" "),
        }),
      );
    }
  }

  return map;
}

// --- Centre stage -----------------------------------------------------------

function renderStage(current: ClientView): HTMLElement {
  const pane = h("div", { class: "pane pane--stage" });

  if (notice) pane.append(h("div", { class: "notice", text: notice }));

  switch (current.phase) {
    case "lobby":
      pane.append(renderSetup(current));
      break;
    case "intro":
    case "categoryReveal":
      pane.append(
        h("div", { class: "eyebrow", text: "Opening" }),
        h("div", {
          class: "clue-read",
          text: "The board is running its opening. Continue when the room is ready.",
        }),
        actions(
          h("button", {
            class: "btn btn--primary",
            text: "Continue",
            onclick: () => act({ type: "advanceIntro" }),
          }),
        ),
      );
      break;
    case "board":
      pane.append(renderPickPrompt(current));
      break;
    case "dailyDoubleWager":
      pane.append(renderDailyDouble(current));
      break;
    case "clue":
    case "clueResolved":
      pane.append(renderClue(current));
      break;
    case "roundEnd":
      pane.append(renderRoundEnd(current));
      break;
    case "finalWager":
    case "finalClue":
    case "finalReveal":
      pane.append(renderFinal(current));
      break;
    case "podium":
      pane.append(renderPodium(current));
      break;
  }

  return pane;
}

function actions(...children: (Node | null)[]): HTMLElement {
  return h(
    "div",
    { class: "actions" },
    ...children.filter((child): child is Node => child !== null),
  );
}

function renderSetup(current: ClientView): HTMLElement {
  const setup = h("div", { class: "setup" });

  const fileInput = h("input", {
    type: "file",
    accept: "application/json,.json",
    style: { display: "none" },
    onchange: (event: Event) => {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (file) void loadFile(file);
    },
  });

  const dropzone = h(
    "div",
    {
      class: "dropzone",
      tabindex: "0",
      role: "button",
      onclick: () => fileInput.click(),
      onkeydown: (event: KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          fileInput.click();
        }
      },
      ondragover: (event: DragEvent) => {
        event.preventDefault();
        dropzone.classList.add("dropzone--over");
      },
      ondragleave: () => dropzone.classList.remove("dropzone--over"),
      ondrop: (event: DragEvent) => {
        event.preventDefault();
        dropzone.classList.remove("dropzone--over");
        const file = event.dataTransfer?.files[0];
        if (file) void loadFile(file);
      },
    },
    h("div", { class: "eyebrow", text: "Custom game" }),
    h("div", { text: "Drop a game JSON here, or click to choose one" }),
  );

  setup.append(
    h("div", { class: "eyebrow", text: "Game" }),
    h("div", {
      class: "clue-read",
      text: current.hasGame
        ? `Loaded: ${current.title}`
        : "No game loaded yet.",
    }),
    dropzone,
    fileInput,
    // The bank is the primary path now, so it leads.
    h("div", { class: "eyebrow", text: "Question bank" }),
    h("div", {
      class: "hint",
      text:
        current.bankGamesLeft === undefined
          ? "Checking the bank…"
          : current.bankGamesLeft === 0
            ? "The bank has no unused questions left. Clear questions/ledger.json to start reusing them."
            : `Enough unused questions for ${current.bankGamesLeft} more ${current.bankGamesLeft === 1 ? "game" : "games"}. Nothing already played will come up again.`,
    }),
    // Never let the host believe questions were checked when they weren't.
    h("div", {
      class: current.bankVerifiedOnly ? "hint" : "notice",
      text: !current.bankGamesLeft
        ? ""
        : current.bankVerifiedOnly
          ? "Dealing fact-checked questions only."
          : "These questions have not been fact-checked. Expect the occasional wrong answer, and use the score controls to fix a bad ruling.",
    }),
    actions(
      h("button", {
        class: "btn btn--primary",
        text: "Generate a quiz",
        disabled: current.bankGamesLeft === 0,
        onclick: () => act({ type: "generateGame" }),
      }),
    ),
    h("div", { class: "eyebrow", text: "Or load one" }),
    actions(
      h("button", {
        class: "btn",
        text: "Load the demo game",
        onclick: () => act({ type: "loadGame", file: demoGame as never }),
      }),
      h("button", {
        class: "btn",
        text: "Load the picture & audio sample",
        onclick: () => act({ type: "loadGame", file: mediaGame as never }),
      }),
      h("button", {
        class: "btn btn--primary",
        text: "Start the game",
        disabled: !current.hasGame || current.players.length === 0,
        onclick: () => act({ type: "startGame" }),
      }),
    ),
    h("div", { class: "eyebrow", text: "Players at this keyboard" }),
    renderKeyboardPlayerForm(),
    h("div", {
      class: "hint",
      text: "Players on phones join by scanning the QR on the board. Anyone sitting at the board machine can have a key instead - both kinds play in the same game.",
    }),
  );

  return setup;
}

function renderKeyboardPlayerForm(): HTMLElement {
  const name = h("input", {
    class: "input",
    placeholder: "Name",
    maxlength: "16",
  });
  const key = h("input", {
    class: "input",
    placeholder: "Key",
    maxlength: "1",
    style: { maxWidth: "5rem" },
  });

  const submit = () => {
    if (!name.value.trim() || !key.value.trim()) return;
    act({
      type: "addKeyboardPlayer",
      name: name.value.trim(),
      key: key.value.trim(),
    });
    name.value = "";
    key.value = "";
    name.focus();
  };

  for (const input of [name, key]) {
    input.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Enter") submit();
    });
  }

  return h(
    "div",
    { class: "field" },
    name,
    key,
    h("button", { class: "btn", text: "Add", onclick: submit }),
  );
}

async function loadFile(file: File): Promise<void> {
  try {
    const text = await file.text();
    act({ type: "loadGame", file: JSON.parse(text) });
  } catch (error) {
    notice = `Couldn't read ${file.name} - ${(error as Error).message}`;
    builtSignature = "";
    render();
  }
}

function renderPickPrompt(current: ClientView): HTMLElement {
  const control = current.players.find((player) => player.hasControl);
  return h(
    "div",
    { class: "setup" },
    h("div", { class: "eyebrow", text: "Pick a clue" }),
    h("div", {
      class: "clue-read",
      text: control
        ? `${control.name} has the board. Pick the clue they call for.`
        : "Nobody has the board yet. Pick the opening clue.",
    }),
    renderPicker(current),
  );
}

/**
 * The board picker.
 *
 * Every cell is a direct child of one grid, so the rows line up regardless of
 * how many lines each category name wraps to. Laying this out as a row of
 * independent columns - the obvious approach - is what made it ragged: each
 * column sized its own header, so the $400 row sat at a different height in
 * every column.
 */
function renderPicker(current: ClientView): HTMLElement {
  const board = current.board;
  if (!board) return h("div");

  const columns = board.categories.length;
  const rows = board.categories[0]?.tiles.length ?? 5;
  const picker = h("div", {
    class: "picker",
    style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` },
  });

  for (const category of board.categories) {
    picker.append(h("div", { class: "picker__head", text: category.name }));
  }

  for (let row = 0; row < rows; row += 1) {
    for (const category of board.categories) {
      const tile = category.tiles[row];
      if (!tile) continue;
      picker.append(
        h("button", {
          class: `picker__cell${tile.dailyDouble && !tile.played ? " picker__cell--dd" : ""}`,
          text: tile.played ? "" : money(tile.value),
          disabled: tile.played,
          title: tile.clue ?? "",
          onclick: () => act({ type: "pickClue", clueId: tile.id }),
        }),
      );
    }
  }

  return picker;
}

function renderDailyDouble(current: ClientView): HTMLElement {
  const player = current.players.find((candidate) => candidate.isAnswering);
  const container = h(
    "div",
    { class: "setup" },
    h("div", { class: "eyebrow", text: "Daily Double" }),
    h("div", {
      class: "clue-read",
      text: player
        ? `${player.name} is wagering on their phone. Enter it here instead if they would rather call it out.`
        : "Waiting on a wager.",
    }),
  );

  if (player) {
    const amount = h("input", {
      class: "input",
      type: "number",
      placeholder: "Wager",
      min: "5",
    });
    const submit = () => {
      const value = Number(amount.value);
      if (Number.isFinite(value))
        act({ type: "setWagerFor", playerId: player.id, amount: value });
    };
    amount.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Enter") submit();
    });
    container.append(
      h(
        "div",
        { class: "field" },
        amount,
        h("button", {
          class: "btn btn--primary",
          text: "Lock it in",
          onclick: submit,
        }),
      ),
    );
  }

  return container;
}

function renderClue(current: ClientView): HTMLElement {
  const clue = current.clue;
  if (!clue) return h("div");

  const live = answering();
  const container = h("div", { class: "setup", style: { flex: "1" } });

  container.append(
    h(
      "div",
      { class: "stage-head" },
      h("div", { class: "stage-head__category", text: clue.category }),
      h("div", {
        class: "stage-head__value",
        text: clue.dailyDouble
          ? `Daily Double · ${money(stake(current))}`
          : money(clue.value),
      }),
    ),
    h("div", { class: "clue-read", text: clue.text }),
    h(
      "div",
      { class: "answer-box" },
      h("div", { class: "answer-box__label", text: "Correct response" }),
      h("div", { class: "answer-box__text", text: clue.answer ?? "" }),
    ),
  );

  container.append(renderBuzzStatus(current, live));

  container.append(
    h(
      "div",
      { class: "judge" },
      h("button", {
        class: "btn judge__btn judge__btn--correct",
        text: "✓ Correct",
        disabled: !judgeable(),
        onclick: () => act({ type: "judge", correct: true }),
      }),
      h("button", {
        class: "btn judge__btn judge__btn--wrong",
        text: "✗ Wrong",
        disabled: !judgeable(),
        onclick: () => act({ type: "judge", correct: false }),
      }),
    ),
  );

  container.append(
    actions(
      current.phase === "clue" && current.buzzArming
        ? h("button", {
            class: "btn btn--primary",
            text: "Open now",
            onclick: () => act({ type: "openBuzzersNow" }),
          })
        : null,
      current.phase === "clue" &&
        !current.buzzersOpen &&
        !current.buzzArming &&
        !live &&
        !clue.dailyDouble
        ? h("button", {
            class: "btn btn--primary",
            text: "Open buzzers",
            onclick: () => act({ type: "openBuzzers" }),
          })
        : null,
      current.phase === "clue"
        ? h("button", {
            class: "btn",
            text: "Nobody got it",
            onclick: () => act({ type: "revealAnswer" }),
          })
        : null,
      current.phase === "clueResolved"
        ? h("button", {
            class: "btn btn--primary",
            text: "Back to the board",
            onclick: () => act({ type: "backToBoard" }),
          })
        : null,
    ),
    h("div", {
      class: "hint",
      html: "<kbd>space</kbd> open buzzers / skip the count / next · <kbd>y</kbd> correct · <kbd>n</kbd> wrong · <kbd>r</kbd> reveal",
    }),
  );

  return container;
}

/** Who is in, how close it was, and whichever clock is currently running. */
function renderBuzzStatus(
  current: ClientView,
  live: ClientView["players"][number] | null,
): HTMLElement {
  const status = h("div", { class: "buzz-status" });

  if (live) {
    status.append(
      h("div", {
        class: "buzz-status__name",
        style: { "--player-color": playerColor(live.colorIndex) } as never,
        text: live.name,
      }),
    );
    const queued = current.players
      .filter((player) => player.buzzDeltaMs !== null && player.id !== live.id)
      .sort((a, b) => (a.buzzDeltaMs ?? 0) - (b.buzzDeltaMs ?? 0));
    if (queued.length > 0) {
      status.append(
        h("div", {
          class: "buzz-status__queue",
          text: queued
            .map(
              (player) =>
                `${player.name} +${((player.buzzDeltaMs ?? 0) / 1000).toFixed(2)}s`,
            )
            .join(" · "),
        }),
      );
    }
    status.append(clock("answer", current));
  } else if (current.buzzArming) {
    status.append(
      h("div", { class: "eyebrow", text: "Buzzers opening" }),
      clock("arming", current),
    );
  } else if (current.buzzersOpen) {
    status.append(
      h("div", { class: "eyebrow", text: "Buzzers are open" }),
      clock("window", current),
    );
  } else if (current.phase === "clue") {
    status.append(
      h("div", {
        class: "eyebrow",
        text: "Read the clue, then open the buzzers",
      }),
    );
  }

  return status;
}

/**
 * A countdown that animates without re-rendering: the ticker writes into the
 * value's text node and the bar's `--fill` custom property directly.
 */
function clock(
  kind: "arming" | "window" | "answer",
  current: ClientView,
): HTMLElement {
  const deadline =
    kind === "arming"
      ? current.buzzOpensAt
      : kind === "window"
        ? current.buzzClosesAt
        : current.answerDueAt;
  const span =
    kind === "arming"
      ? BUZZ_ARM_MS
      : kind === "window"
        ? BUZZ_WINDOW_MS
        : ANSWER_WINDOW_MS;

  const value = h("div", { class: "clock__value", text: "-" });
  const fill = h("div", { class: "clock__fill" });
  const element = h(
    "div",
    { class: `clock${kind === "arming" ? " clock--arming" : ""}` },
    value,
    h("div", { class: "clock__bar" }, fill),
  );

  stopTicker = onTick(() => {
    const left = countdown.remaining(deadline);
    value.textContent = `${left.toFixed(1)}s`;
    fill.style.setProperty(
      "--fill",
      String(countdown.progress(deadline, span)),
    );
    element.classList.toggle("clock--urgent", kind !== "arming" && left < 2);
  });

  return element;
}

function stake(current: ClientView): number {
  const live = answering();
  if (!current.clue) return 0;
  if (!current.clue.dailyDouble) return current.clue.value;
  return live?.wager ?? 0;
}

function renderRoundEnd(current: ClientView): HTMLElement {
  const more = current.roundIndex + 1 < current.roundCount;
  return h(
    "div",
    { class: "setup" },
    h("div", { class: "eyebrow", text: "Round complete" }),
    h("div", {
      class: "clue-read",
      text: more
        ? "That board is cleared. Double Jeopardy! is next."
        : "Both boards are cleared. Final Jeopardy! is next.",
    }),
    actions(
      more
        ? h("button", {
            class: "btn btn--primary",
            text: "Start the next round",
            onclick: () => act({ type: "nextRound" }),
          })
        : null,
      h("button", {
        class: more ? "btn" : "btn btn--primary",
        text: "Go to Final Jeopardy!",
        onclick: () => act({ type: "startFinal" }),
      }),
    ),
  );
}

function renderFinal(current: ClientView): HTMLElement {
  const final = current.final;
  if (!final) return h("div");

  const finalists = current.players.filter((player) => player.isFinalist);
  const container = h(
    "div",
    { class: "setup", style: { flex: "1" } },
    h(
      "div",
      { class: "stage-head" },
      h("div", { class: "stage-head__category", text: final.category }),
      h("div", { class: "stage-head__value", text: "Final" }),
    ),
  );

  if (current.phase === "finalWager") {
    container.append(
      h("div", { class: "eyebrow", text: "Wagers" }),
      h(
        "div",
        { class: "wager-list" },
        ...finalists.map((player) =>
          h("div", {
            class: "hint",
            text: `${player.name} - ${player.hasWagered ? money(player.wager ?? 0) : "still wagering"} (max ${money(player.score)})`,
          }),
        ),
      ),
      actions(
        h("button", {
          class: "btn btn--primary",
          text: "Reveal the clue",
          disabled: finalists.some((player) => !player.hasWagered),
          onclick: () => act({ type: "revealFinalClue" }),
        }),
      ),
    );
    return container;
  }

  container.append(
    h("div", { class: "clue-read", text: final.text ?? "" }),
    h(
      "div",
      { class: "answer-box" },
      h("div", { class: "answer-box__label", text: "Correct response" }),
      h("div", { class: "answer-box__text", text: final.answer ?? "" }),
    ),
  );

  if (current.phase === "finalClue") {
    container.append(
      h(
        "div",
        { class: "wager-list" },
        ...finalists.map((player) =>
          h("div", {
            class: "hint",
            text: `${player.name} - ${player.hasResponded ? "locked in" : "still writing"}`,
          }),
        ),
      ),
      actions(
        h("button", {
          class: "btn btn--primary",
          text: "Start revealing",
          onclick: () => act({ type: "beginFinalReveal" }),
        }),
      ),
    );
    return container;
  }

  const spotlight = current.players.find(
    (player) => player.id === final.spotlightPlayerId,
  );
  if (spotlight) {
    container.append(
      h("div", {
        class: "eyebrow",
        text: `Revealing ${final.revealCount + 1} of ${final.revealOrder.length}`,
      }),
      h(
        "div",
        { class: "answer-box" },
        h("div", {
          class: "answer-box__label",
          text: `${spotlight.name} wrote`,
        }),
        h("div", {
          class: "answer-box__text",
          text: spotlight.finalResponse || "(nothing)",
        }),
        h("div", {
          class: "hint",
          text: `Wagered ${money(spotlight.wager ?? 0)}`,
        }),
      ),
      h(
        "div",
        { class: "judge" },
        h("button", {
          class: "btn judge__btn judge__btn--correct",
          text: "✓ Correct",
          onclick: () => act({ type: "judgeFinal", correct: true }),
        }),
        h("button", {
          class: "btn judge__btn judge__btn--wrong",
          text: "✗ Wrong",
          onclick: () => act({ type: "judgeFinal", correct: false }),
        }),
      ),
    );
  }

  return container;
}

function renderPodium(current: ClientView): HTMLElement {
  const ranked = [...current.players].sort((a, b) => b.score - a.score);
  return h(
    "div",
    { class: "setup" },
    h("div", { class: "eyebrow", text: "Final scores" }),
    ...ranked.map((player) =>
      h("div", {
        class: "clue-read",
        text: `${player.name} - ${money(player.score)}`,
      }),
    ),
    actions(
      h("button", {
        class: "btn btn--primary",
        text: "Play again",
        onclick: () => act({ type: "resetGame" }),
      }),
    ),
  );
}

// --- Right rail -------------------------------------------------------------

function renderPlayers(current: ClientView): HTMLElement {
  const pane = h(
    "div",
    { class: "pane" },
    h("div", { class: "eyebrow", text: "Players" }),
  );

  if (current.players.length === 0) {
    pane.append(
      h("div", {
        class: "hint",
        text: "Nobody has joined yet. The board is showing the QR code.",
      }),
    );
    return pane;
  }

  const table = h("div", { class: "players" });

  for (const player of current.players) {
    const row = h("div", {
      class: [
        "player-row",
        player.isAnswering ? "player-row--answering" : "",
        player.connected ? "" : "player-row--away",
      ]
        .filter(Boolean)
        .join(" "),
      style: { "--player-color": playerColor(player.colorIndex) } as never,
    });

    row.append(
      h("div", { class: "player-row__name", text: player.name }),
      h("div", {
        class: `player-row__score${player.score < 0 ? " player-row__score--negative" : ""}`,
        text: money(player.score),
      }),
    );

    const meta = h("div", { class: "player-row__meta" });
    meta.append(
      h("span", {
        class: `tag ${player.connected ? "tag--live" : "tag--off"}`,
        text:
          player.kind === "keyboard"
            ? `key ${player.key}`
            : player.connected
              ? "live"
              : "away",
      }),
    );
    if (player.hasControl)
      meta.append(h("span", { class: "tag tag--control", text: "board" }));
    if (player.lockedOut)
      meta.append(h("span", { class: "tag", text: "locked out" }));
    if (player.buzzDeltaMs !== null && player.buzzDeltaMs > 0) {
      meta.append(
        h("span", { text: `+${(player.buzzDeltaMs / 1000).toFixed(2)}s` }),
      );
    }

    // Score corrections, because rulings get reversed.
    const nudges = h("div", { class: "nudges" });
    for (const delta of [-100, 100] as const) {
      nudges.append(
        h("button", {
          class: "nudge",
          text: delta > 0 ? "+" : "−",
          title: `${delta > 0 ? "Add" : "Subtract"} 100`,
          onclick: () =>
            act({ type: "adjustScore", playerId: player.id, delta }),
        }),
      );
    }
    nudges.append(
      h("button", {
        class: "nudge",
        text: "±",
        title: "Adjust by a custom amount",
        onclick: () => {
          const entered = prompt(
            `Adjust ${player.name}'s score by how much?`,
            "0",
          );
          const delta = Number(entered);
          if (entered !== null && Number.isFinite(delta) && delta !== 0) {
            act({ type: "adjustScore", playerId: player.id, delta });
          }
        },
      }),
      h("button", {
        class: "nudge nudge--danger",
        text: "×",
        title: "Remove this player",
        onclick: () => {
          if (confirm(`Remove ${player.name} from the game?`))
            act({ type: "removePlayer", playerId: player.id });
        },
      }),
    );
    meta.append(nudges);

    row.append(meta);
    table.append(row);
  }

  pane.append(table);

  if (current.phase !== "lobby") {
    pane.append(
      actions(
        h("button", {
          class: "btn",
          text: "Reset game",
          onclick: () => {
            if (
              confirm(
                "Reset scores and return to the lobby? The loaded game stays.",
              )
            )
              act({ type: "resetGame" });
          },
        }),
      ),
    );
  }

  return pane;
}

// Connect last: `connect()` reports status synchronously, which renders, so all
// module state it touches has to exist first.
connection.connect();
