// What is shown of the Bluetooth devices nobody has said yes to (strangers.ts):
// a line for each in the login's and the lock's dialog, and a question about
// each on the desktop.
import { Box, Text } from "../../../sdk/gui/toolkit.ts";
import { computed, effect, root, type ReadSignal } from "../../../sdk/std/signal.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { bringDialogForward } from "../../../sdk/system/dialog/internal/open-dialog.ts";
import type { Stranger, Strangers } from "./strangers.ts";

const USE = "use";
/** One paired in the Chooser is on the list a moment after it comes. */
const SETTLE_MS = 2500;
/** As many as the login's dialog has room for. */
const LINES = 3;

const RESTING = "Too many wrong. Wait five minutes";

function progressOf({ code, typed, wrong }: Stranger): string {
  if (code === null) return RESTING;
  if (typed) return "•".repeat(typed);
  return wrong ? "Wrong. This is a new one" : "";
}

/** Its name, its number, and how far that is typed. */
function numberLine(stranger: ReadSignal<Stranger | null>): Box {
  const text = (of: (now: Stranger) => string) =>
    computed(() => {
      const now = stranger.get();
      return now ? of(now) : "";
    });
  const code = text((now) => now.code ?? "");
  return new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .children([
      new Text()
        .size(15)
        .w(96)
        .flexNone()
        .ellipsis()
        .bindText(text((now) => now.name)),
      new Text()
        .size(22)
        .letterSpacing(0.15)
        .flexNone()
        .bindText(code)
        .bindVisible(computed(() => code.get() !== "")),
      new Text().size(14).grow().minW(0).role("status").bindText(text(progressOf)),
    ])
    .bindVisible(computed(() => stranger.get() !== null));
}

const LOGIN_WORDS = (count: number) =>
  count > 1
    ? "New Bluetooth keyboards are not used yet. Type its number on the one in your hands:"
    : "A new Bluetooth keyboard is not used yet. If it is in your hands, type its number on it:";

/** A line for each keyboard, for whoever has none yet to press a button with. */
export function strangerRow(
  strangers: ReadSignal<readonly Stranger[]>,
  words: (count: number) => string = LOGIN_WORDS,
): Box {
  const more = computed(() => strangers.get().length - LINES);
  return new Box()
    .flexCol()
    .gap(4)
    .children([
      new Text()
        .size(15)
        .preWrap()
        .bindText(computed(() => words(strangers.get().length))),
      ...Array.from({ length: LINES }, (_, at) =>
        numberLine(computed(() => strangers.get()[at] ?? null)),
      ),
      new Text()
        .size(14)
        .bindText(computed(() => `and ${String(more.get())} more`))
        .bindVisible(computed(() => more.get() > 0)),
    ])
    .bindVisible(computed(() => strangers.get().length > 0));
}

/** Asks about each on the desktop, until the returned function runs. */
export function askAboutStrangers(strangers: Strangers, settleMs = SETTLE_MS): () => void {
  const { asked } = strangers;
  return root((dispose) => {
    /** Those that are asked about, and what takes each question away. */
    const open = new Map<string, () => void>();
    const ask = async ({ address, name, isKeyboard }: Stranger, ended: AbortSignal) => {
      const does = isKeyboard
        ? "It could type like the keyboard you have."
        : "It could point and press like the mouse you have.";
      const dialog = customDialog({
        title: `New Bluetooth ${isKeyboard ? "Keyboard" : "Device"}`,
        body: new Box()
          .flexCol()
          .gap(8)
          .w(360)
          .children([
            new Text(`“${name}” came over Bluetooth and is not used yet. ${does}`),
            // All of them: this question may cover another's.
            strangerRow(
              strangers.typing,
              () => "A keyboard is also used once its number is typed on it:",
            ),
          ]),
        // What Enter and Escape press: this may open as the user types.
        okLabel: "Do Not Use It",
        cancel: false,
        extraButtons: [{ label: "Use It", value: USE }],
        modal: false,
        signal: ended,
      });
      bringDialogForward(dialog);
      const answer = await dialog.result();
      if (ended.aborted) return;
      if (answer === USE) strangers.use(address);
      else strangers.leave(address);
    };
    const begin = (address: string) => {
      const ended = new AbortController();
      const timer = setTimeout(() => {
        // Each part of a device comes on its own: what it is, is known now.
        const stranger = asked.get().find((each) => each.address === address);
        if (stranger)
          ask(stranger, ended.signal).catch((error: unknown) => {
            console.warn("[bluetooth] nobody was asked about a new device:", String(error));
          });
      }, settleMs);
      open.set(address, () => {
        clearTimeout(timer);
        ended.abort();
      });
    };
    effect(() => {
      const now = new Set(asked.get().map((each) => each.address));
      for (const [address, close] of open)
        if (!now.has(address)) {
          open.delete(address);
          close();
        }
      for (const address of now) if (!open.has(address)) begin(address);
    });
    return () => {
      dispose();
      for (const close of open.values()) close();
      open.clear();
    };
  });
}
