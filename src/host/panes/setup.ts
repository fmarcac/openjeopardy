/**
 * The lobby pane: get a game in, get players in, start.
 *
 * The bank leads, because dealing a board is the path almost every game night
 * actually takes; loading a file by hand is the exception below it.
 */

import { h } from "../../client/dom.js";
import demoGame from "../../../games/demo.json";
import mediaGame from "../../../games/media-sample.json";
import type { ClientView } from "../../shared/views.js";
import {
  actions,
  button,
  eyebrow,
  field,
  hint,
  input,
  type Cockpit,
} from "../ui.js";

/**
 * What the host is told about the bank.
 *
 * The last line matters more than it looks: the game will happily deal
 * unchecked questions rather than refuse to start, but it must never let the
 * host believe those questions were checked.
 */
function bankStatus(view: ClientView): HTMLElement[] {
  const left = view.bankGamesLeft;

  const summary =
    left === undefined
      ? "Checking the bank…"
      : left === 0
        ? "The bank has no unused questions left. Clear questions/ledger.json to start reusing them."
        : `Enough unused questions for ${left} more ${left === 1 ? "game" : "games"}. Nothing already played will come up again.`;

  const caveat = !left
    ? null
    : view.bankVerifiedOnly
      ? hint("Dealing fact-checked questions only.")
      : h("div", {
          class: "notice",
          text: "These questions have not been fact-checked. Expect the occasional wrong answer, and use the score controls to fix a bad ruling.",
        });

  return [eyebrow("Question bank"), hint(summary), ...(caveat ? [caveat] : [])];
}

/** Drop a game JSON on the cockpit, or click to pick one. */
function renderDropzone(onFile: (file: File) => void): HTMLElement {
  const chooser = h("input", {
    type: "file",
    accept: "application/json,.json",
    style: { display: "none" },
    onchange: (event: Event) => {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (file) onFile(file);
    },
  });

  const zone = h(
    "div",
    {
      class: "dropzone",
      tabindex: "0",
      role: "button",
      onclick: () => chooser.click(),
      onkeydown: (event: KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          chooser.click();
        }
      },
      ondragover: (event: DragEvent) => {
        event.preventDefault();
        zone.classList.add("dropzone--over");
      },
      ondragleave: () => zone.classList.remove("dropzone--over"),
      ondrop: (event: DragEvent) => {
        event.preventDefault();
        zone.classList.remove("dropzone--over");
        const file = event.dataTransfer?.files[0];
        if (file) onFile(file);
      },
    },
    eyebrow("Custom game"),
    h("div", { text: "Drop a game JSON here, or click to choose one" }),
  );

  return h("div", {}, zone, chooser);
}

/** Anyone sitting at the board machine can have a key instead of a phone. */
function renderKeyboardPlayerForm(act: Cockpit["act"]): HTMLElement {
  const name = input({ placeholder: "Name", maxlength: "16" });
  const key = input({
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

  return field([name, key], "Add", submit);
}

export function renderSetup(
  cockpit: Cockpit,
  onFile: (file: File) => void,
): HTMLElement {
  const { view, act } = cockpit;
  return h(
    "div",
    { class: "setup" },
    eyebrow("Game"),
    h("div", {
      class: "clue-read",
      text: view.hasGame ? `Loaded: ${view.title}` : "No game loaded yet.",
    }),
    renderDropzone(onFile),
    ...bankStatus(view),
    actions(
      button({
        text: "Generate a quiz",
        primary: true,
        disabled: view.bankGamesLeft === 0,
        onClick: () => act({ type: "generateGame" }),
      }),
    ),
    eyebrow("Or load one"),
    actions(
      button({
        text: "Load the demo game",
        onClick: () => act({ type: "loadGame", file: demoGame as never }),
      }),
      button({
        text: "Load the picture & audio sample",
        onClick: () => act({ type: "loadGame", file: mediaGame as never }),
      }),
      button({
        text: "Start the game",
        primary: true,
        disabled: !view.hasGame || view.players.length === 0,
        onClick: () => act({ type: "startGame" }),
      }),
    ),
    eyebrow("Players at this keyboard"),
    renderKeyboardPlayerForm(act),
    hint(
      "Players on phones join by scanning the QR on the board. Anyone sitting at the board machine can have a key instead - both kinds play in the same game.",
    ),
    ...renderTestMode(cockpit),
  );
}

/**
 * Test mode.
 *
 * Four simulated players and the demo board, so the whole game can be walked
 * through alone: the buzz race and its photo finish, a Daily Double wager,
 * Final Jeopardy!, the podium. The bots do only what a player does - they ring
 * in, wager, and write a Final response. Judging and picking stay the host's,
 * because the host screen is the thing being exercised.
 */
export function renderTestMode({ view, act }: Cockpit): HTMLElement[] {
  if (view.testMode) {
    return [
      eyebrow("Test mode"),
      hint(
        `${view.players.filter((player) => player.isBot).length} simulated players are in the room. They buzz, wager and answer on their own - you still rule and pick.`,
      ),
      actions(
        button({
          text: "Start the game",
          primary: true,
          disabled: view.players.length === 0,
          onClick: () => act({ type: "startGame" }),
        }),
        button({
          text: "End test mode",
          onClick: () => act({ type: "stopTestMode" }),
        }),
      ),
    ];
  }

  return [
    eyebrow("Test mode"),
    hint(
      "Fill the room with simulated players and the demo board, to try the whole game out on your own.",
    ),
    actions(
      button({
        text: "Start test mode",
        onClick: () => act({ type: "startTestMode", players: 4 }),
      }),
    ),
  ];
}
