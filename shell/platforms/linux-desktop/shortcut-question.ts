// The question which keys a program may hear whatever has the keyboard. It
// comes when the program wants it to, so it is an ordinary window, and its
// yes waits until it could be read (`agree`).
import { Box, Button, computed, dangerColor, signal, Text } from "../../../sdk/gui/toolkit.ts";
import type { ProgramShortcut } from "../../../sdk/system/program-shortcuts.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { NEVER_AGAIN, neverAgainButton } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import type { ShortcutQuestion } from "./global-shortcuts.ts";
import { chordText } from "./shortcut-chords.ts";

const ALLOW = "Allow";
const NONE = "No keys";
/** As many as are read without scrolling on a small screen. */
const SHOWN = 8;
const ROW = 28;

/** Null when the program may have none. */
export async function askForShortcuts(
  question: ShortcutQuestion,
  until: AbortSignal,
): Promise<readonly ProgramShortcut[] | null> {
  const { neverAgain } = question;
  const chosen = new Map(question.shortcuts.map((each) => [each.id, signal(each.keys)]));
  const picking = signal<string | null>(null);
  const refused = signal("");
  let choosing: AbortController | null = null;
  const stopChoosing = () => {
    choosing?.abort();
    choosing = null;
    picking.set(null);
  };
  const choose = async (id: string) => {
    const again = picking.get() === id;
    stopChoosing();
    if (again) return;
    const mine = new AbortController();
    choosing = mine;
    picking.set(id);
    refused.set("");
    const keys = await question.next(mine.signal).catch(() => null);
    if (keys === null || choosing !== mine) return;
    stopChoosing();
    if (keys === "escape") return;
    if (keys === "backspace" || keys === "delete") {
      chosen.get(id)?.set("");
      return;
    }
    const why = question.whyNot(keys);
    if (why !== null) {
      refused.set(why);
      return;
    }
    // The last one that is given them has them.
    for (const each of chosen.values()) if (each.get() === keys) each.set("");
    chosen.get(id)?.set(keys);
  };
  until.addEventListener("abort", stopChoosing, { once: true });
  const rows = question.shortcuts.map(({ id, does }) =>
    new Box()
      .flexRow()
      .gap(8)
      .children([
        new Text(does).grow().minW(0).ellipsis().tooltip(does),
        new Button()
          .w(170)
          .flexNone()
          .ariaLabel(`Keys for ${does}`)
          .bindText(
            computed(() =>
              picking.get() === id
                ? "Press the keys…"
                : chordText(chosen.get(id)?.get() ?? "") || NONE,
            ),
          )
          .onClick(() => void choose(id)),
      ]),
  );
  const list = new Box().flexCol().gap(4).children(rows);
  if (rows.length > SHOWN) list.h(SHOWN * ROW).scrollY();
  const dialog = customDialog({
    title: "Keyboard Shortcuts",
    body: new Box()
      .flexCol()
      .gap(10)
      .w(420)
      .children([
        new Text(`Allow ${question.name} to use these keys in every program?`).preWrap(),
        list,
        new Text()
          .preWrap()
          .bindText(refused)
          .foreground(dangerColor())
          .bindVisible(computed(() => refused.get() !== "")),
        new Text()
          .size(12)
          .bindText(
            computed(() =>
              picking.get() === null
                ? "Click a shortcut to change it."
                : "Press Backspace for no shortcut.",
            ),
          ),
      ]),
    okLabel: "Don't Allow",
    cancel: false,
    extraButtons: [...neverAgainButton(neverAgain), { label: ALLOW, value: ALLOW }],
    agree: [ALLOW],
    modal: false,
    signal: until,
  });
  try {
    const answer = await dialog.result();
    if (answer === NEVER_AGAIN.value) neverAgain?.choose();
    if (answer !== ALLOW) return null;
  } finally {
    until.removeEventListener("abort", stopChoosing);
    stopChoosing();
  }
  return question.shortcuts.map((each) => ({ ...each, keys: chosen.get(each.id)?.get() ?? "" }));
}
