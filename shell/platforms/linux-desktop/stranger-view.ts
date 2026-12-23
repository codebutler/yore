// What is shown of a Bluetooth device nobody has said yes to (strangers.ts):
// a row in the login's and the lock's dialog, and a question on the desktop.
import { Box, Text } from "../../../sdk/gui/toolkit.ts";
import { computed, effect, root, type ReadSignal } from "../../../sdk/std/signal.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { bringDialogForward } from "../../../sdk/system/dialog/internal/open-dialog.ts";
import type { Stranger, Strangers } from "./strangers.ts";

const USE = "use";
/** One paired in the Chooser is on the list a moment after it comes. */
const SETTLE_MS = 2500;

/** How it can show that it is in the user's hand. */
const invitation = ({ code }: Stranger, others: string) =>
  code === null
    ? `Its numbers were wrong too often. ${others}`
    : "If it is in your hands, type this number on it:";

/** The number and how far it is typed. */
function numberRow(stranger: ReadSignal<Stranger | null>): Box {
  const code = computed(() => stranger.get()?.code ?? "");
  const progress = computed(() => {
    const now = stranger.get();
    if (!now) return "";
    if (now.typed) return "•".repeat(now.typed);
    return now.wrong ? "That was another number. This is a new one." : "";
  });
  return new Box()
    .flexRow()
    .items("baseline")
    .gap(12)
    .children([
      new Text().size(22).letterSpacing(0.15).flexNone().bindText(code),
      new Text().size(14).grow().minW(0).role("status").bindText(progress),
    ])
    .bindVisible(computed(() => code.get() !== ""));
}

/** For the dialog of a login, which has no keyboard yet to press a button. */
export function strangerRow(stranger: ReadSignal<Stranger | null>): Box {
  return new Box()
    .flexCol()
    .gap(4)
    .children([
      new Text()
        .size(15)
        .preWrap()
        .bindText(
          computed(() => {
            const now = stranger.get();
            return now
              ? `“${now.name}” is a new Bluetooth keyboard and is not used yet. ${invitation(now, "Use another keyboard.")}`
              : "";
          }),
        ),
      numberRow(stranger),
    ])
    .bindVisible(computed(() => stranger.get() !== null));
}

/** Asks about each on the desktop, until the returned function runs. */
export function askAboutStrangers(strangers: Strangers, settleMs = SETTLE_MS): () => void {
  const { asked } = strangers;
  return root((dispose) => {
    const address = computed(() => asked.get()?.address ?? null);
    let over = () => {};
    const ask = async (which: string, ended: AbortSignal) => {
      const now = asked.get();
      if (!now) return;
      const kind = now.isKeyboard ? "keyboard" : "device";
      const does = now.isKeyboard
        ? "It could type like the keyboard you have."
        : "It could point and press like the mouse you have.";
      const body = new Box()
        .flexCol()
        .gap(8)
        .w(360)
        .children([
          new Text(`“${now.name}” came over Bluetooth and is not used yet. ${does}`),
          new Text()
            .bindText(
              computed(() => {
                const next = asked.get();
                return next ? invitation(next, "Press Use It if it is yours.") : "";
              }),
            )
            .bindVisible(computed(() => asked.get()?.isKeyboard === true)),
          numberRow(asked).bindVisible(
            computed(() => asked.get()?.isKeyboard === true && asked.get()?.code !== null),
          ),
        ]);
      const dialog = customDialog({
        title: `New Bluetooth ${kind === "keyboard" ? "Keyboard" : "Device"}`,
        body,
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
      if (answer === USE) strangers.use(which);
      else strangers.leave(which);
    };
    effect(() => {
      const which = address.get();
      over();
      if (!which) return;
      const ended = new AbortController();
      const timer = setTimeout(() => {
        ask(which, ended.signal).catch((error: unknown) => {
          console.warn("[bluetooth] nobody was asked about a new device:", String(error));
        });
      }, settleMs);
      over = () => {
        clearTimeout(timer);
        ended.abort();
      };
    });
    return () => {
      over();
      dispose();
    };
  });
}
