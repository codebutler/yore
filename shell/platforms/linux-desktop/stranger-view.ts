// What is shown of the Bluetooth devices nobody has said yes to (strangers.ts):
// a line for each in the login's and the lock's dialog, and a question about
// each on the desktop.
import { Box, Text, type Widget, type Window } from "../../../sdk/gui/toolkit.ts";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import { computed, effect, root, type ReadSignal } from "../../../sdk/std/signal.ts";
import {
  bringDialogForward,
  permissionDialog,
} from "../../../sdk/system/dialog/internal/open-dialog.ts";
import { workingArea } from "../../../sdk/system/windows/internal/index.ts";
import type { Stranger, Strangers } from "./strangers.ts";

const ALLOW = "allow";
/** One paired in the Chooser is on the list a moment after it comes. */
const SETTLE_MS = 2500;
/** As many as the login's dialog has room for. */
const LINES = 3;

const RESTING = "Too many wrong numbers. Wait five minutes.";

function progressOf({ code, typed, wrong }: Stranger): string {
  if (code === null) return RESTING;
  if (typed) return "•".repeat(typed);
  return wrong ? "Wrong number." : "";
}

/** A line that says to type a keyboard's number, and how far that is typed.
 *  `before` and `after` stand around the number. */
function numberLine(
  stranger: ReadSignal<Stranger | null>,
  before: Widget,
  after: readonly Widget[] = [],
): Box {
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
      before,
      new Text()
        .size(22)
        .letterSpacing(0.15)
        .flexNone()
        .bindText(code)
        .bindVisible(computed(() => code.get() !== "")),
      ...after,
      new Text().size(14).grow().minW(0).role("status").bindText(text(progressOf)),
    ])
    .bindVisible(computed(() => stranger.get() !== null));
}

/** The number in a sentence, which stops before it while there is none. */
function numberSentence(stranger: ReadSignal<Stranger | null>, before: string, rest = ""): Box {
  const has = computed(() => (stranger.get()?.code ?? null) !== null);
  const word = (text: ReadSignal<string>) =>
    new Text()
      .size(15)
      .flexNone()
      .bindText(text)
      .bindVisible(computed(() => text.get() !== ""));
  return numberLine(stranger, word(computed(() => (has.get() ? before : rest))), [
    word(computed(() => (has.get() ? "on it." : ""))),
  ]);
}

/** The new keyboards at the login and the lock, for whoever has none yet to
 *  press a button with: one in a sentence, several in a line each. */
export function strangerRow(strangers: ReadSignal<readonly Stranger[]>): Box {
  const count = computed(() => strangers.get().length);
  const more = computed(() => count.get() - LINES);
  const only = computed(() => (count.get() === 1 ? (strangers.get()[0] ?? null) : null));
  const oneOf = (at: number) =>
    computed(() => (count.get() > 1 ? (strangers.get()[at] ?? null) : null));
  return new Box()
    .flexCol()
    .gap(4)
    .children([
      numberSentence(only, "New keyboard? Type", "New keyboard?"),
      new Text("To use a new keyboard, type its number on it:")
        .size(15)
        .bindVisible(computed(() => count.get() > 1)),
      ...Array.from({ length: LINES }, (_, at) => {
        const stranger = oneOf(at);
        return numberLine(
          stranger,
          new Text()
            .size(15)
            .w(96)
            .flexNone()
            .ellipsis()
            .bindText(computed(() => stranger.get()?.name ?? "")),
        );
      }),
      new Text()
        .size(14)
        .bindText(computed(() => `and ${String(more.get())} more`))
        .bindVisible(computed(() => more.get() > 0)),
    ])
    .bindVisible(computed(() => count.get() > 0));
}

/** Between two questions. */
const GAP = 10;

/** Where a question of this size covers none of those `taken`, the middle
 *  first; null when there is no room. */
export function freePlace(
  { width, height }: Pick<DesktopRect, "width" | "height">,
  taken: readonly DesktopRect[],
  area: DesktopRect,
): { readonly left: number; readonly top: number } | null {
  const isFree = ({ left, top }: { readonly left: number; readonly top: number }) =>
    left >= area.left &&
    top >= area.top &&
    left + width <= area.left + area.width &&
    top + height <= area.top + area.height &&
    taken.every(
      (each) =>
        left >= each.left + each.width ||
        each.left >= left + width ||
        top >= each.top + each.height ||
        each.top >= top + height,
    );
  const places = [
    {
      left: Math.round(area.left + (area.width - width) / 2),
      top: Math.round(area.top + (area.height - height) / 2),
    },
    ...taken.flatMap((each) => [
      { left: each.left, top: each.top + each.height + GAP },
      { left: each.left, top: each.top - height - GAP },
      { left: each.left + each.width + GAP, top: each.top },
      { left: each.left - width - GAP, top: each.top },
    ]),
  ];
  return places.find(isFree) ?? null;
}

/** Asks about each on the desktop, until the returned function runs. */
export function askAboutStrangers(strangers: Strangers, settleMs = SETTLE_MS): () => void {
  const { asked } = strangers;
  return root((dispose) => {
    /** Those that are asked about, and what takes each question away. */
    const open = new Map<string, () => void>();
    /** Their windows, the oldest first. */
    const shown = new Map<Window, Stranger>();
    // Each keyboard's number is in its own question, and whoever has no other
    // keyboard or mouse can move nothing out of its way. So none covers
    // another; without room for that, a keyboard's stays in front of a mouse's,
    // and the newest keyboard's of all: switching it off and on brings it back.
    const place = (win: Window, { isKeyboard }: Stranger) => {
      const frame = win.frame();
      const others = [...shown.keys()].filter((each) => each !== win);
      const free = freePlace(
        frame,
        others.map((each) => each.frame()),
        workingArea(frame),
      );
      if (free) win.setGeometry(free);
      else if (!isKeyboard)
        for (const each of others) if (shown.get(each)?.isKeyboard) each.activate();
    };
    const show = (win: Window, stranger: Stranger) => {
      if (win.lifecycle !== "mounted") return;
      shown.set(win, stranger);
      win.own(() => void shown.delete(win));
      let isPlaced = false;
      const once = () => {
        const { width, height } = win.frame();
        if (isPlaced || !width || !height) return;
        isPlaced = true;
        place(win, stranger);
      };
      once();
      win.onOwnResize(once);
    };
    const ask = async (stranger: Stranger, ended: AbortSignal) => {
      const { address, name, isKeyboard } = stranger;
      const now = computed(() => asked.get().find((each) => each.address === address) ?? null);
      // Its keyboard part may come after the question.
      const typing = computed(() => {
        const each = now.get();
        return each?.isKeyboard ? each : null;
      });
      const dialog = permissionDialog({
        title: isKeyboard ? "New Keyboard" : "New Bluetooth Device",
        body: new Box()
          .flexCol()
          .gap(8)
          .w(360)
          .children([
            new Text().bindText(
              computed(
                () =>
                  `Allow “${name}” to ${isKeyboard || typing.get() ? "type on" : "control"} this computer?`,
              ),
            ),
            numberSentence(typing, "Or type"),
          ]),
        // What Enter and Escape press: this may open as the user types.
        okLabel: "Don't Allow",
        cancel: false,
        extraButtons: [{ label: "Allow", value: ALLOW }],
        modal: false,
        signal: ended,
      });
      bringDialogForward(dialog, (win) => {
        show(win, stranger);
      });
      const answer = await dialog.result();
      if (ended.aborted) return;
      if (answer === ALLOW) strangers.use(address);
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
