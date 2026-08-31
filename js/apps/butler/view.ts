// view.ts — Butler's toolkit chrome. The PlainTalk-style companion window: the
// left column holds the retained animated robot over the state label; the
// right column holds a retained reply surface over the chevron + input row.
// Playback-synced text reveal and stage directions update retained Span values;
// the renderer owns the character sprite, keyframes, and mouth canvas.
//
// The character panel is a FIXED 120px decorative column (not a resizable
// SplitView) — matching the classic utility window; it's a fixed sprite, not a
// nav rail, so there's nothing to resize.

import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { Box as RetainedBox, fg as retainedFg } from "../../../sdk/gui/retained-widgets.ts";
import {
  Window,
  AssistantCharacter,
  Box,
  Label,
  Glyph,
  TextArea,
  fg,
  accent,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import type { ButlerStore } from "./store.ts";

export interface ButlerViewOpts {
  store: ButlerStore;
  onSend: (text: string) => void;
  onEscape: () => void;
  // Hand the retained character and reply surface to the controller.
  makeDriver: (
    character: AssistantCharacter,
    replySurface: RetainedBox,
    chrome: WindowChrome,
  ) => void;
}

export interface ButlerViewHandle {
  root: Widget;
  focusInput(): void;
  clearInput(): void;
}

export function buildButlerView(chrome: WindowChrome, opts: ButlerViewOpts): ButlerViewHandle {
  return mountView(chrome, (cx) => butlerView(cx, opts));
}

function butlerView(cx: ViewCx, opts: ButlerViewOpts): ButlerViewHandle {
  const { store } = opts;

  // Left column: the renderer-owned 64×64 character over the state label.
  const faceHost = new Box().w(64).h(64).flexNone();
  const character = new AssistantCharacter();
  faceHost.mountRetainedRoot(character);
  const stateLabel = new Label()
    .size(12)
    .letterSpacing(0.05)
    .lineHeight("1")
    .color(fg(0.6))
    .align("center")
    .bindText(store.statusLabel);
  const side = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(4)
    .w(120)
    .padX(8)
    .padY(8)
    .borderRight(fg(0.25))
    .child(faceHost)
    .child(stateLabel);

  // Right column: retained reply scroller over the input row.
  const replyHost = new Box().grow().minH(0);
  const replySurface = new RetainedBox()
    .fill()
    .boxBorder()
    .scrollY()
    .preWrap()
    .wrapAnywhere()
    .padX(8)
    .padY(8)
    .borderBottom(retainedFg(0.25))
    .selectable();
  replyHost.mountRetainedRoot(replySurface);

  const input = new TextArea()
    .rows(1)
    .placeholder("Enter query…")
    .spellcheck(false)
    .grow()
    .minW(0)
    .resize("none")
    .bg("transparent")
    .borderNone()
    .padY(4)
    .lineHeight(1.3)
    .autoGrow(5)
    .bindDisabled(store.inputDisabled)
    .bindReadOnly(store.inputReadOnly)
    .focusStyle((t) => t.outline("none"))
    .onKeyDown((e) => {
      if (e.key === "Enter" && !e.shift) {
        e.preventDefault();
        if (store.inputReadOnly.get()) return; // a turn is in flight
        opts.onSend(input.getValue());
      } else if (e.key === "Escape") {
        e.preventDefault();
        opts.onEscape();
      }
    });

  const prompt = new Glyph("px-chevron-right", { box: 14, icon: 14 }).h("1.3em").color(fg(0.7));
  const inputRow = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(4)
    .bg("var(--bg-input)")
    .child(prompt)
    .child(input);

  const main = new Box().grow().flexCol().minW(0).child(replyHost).child(inputRow);

  const root = new Window(cx.chrome)
    .flexRow()
    .items("stretch")
    .boxBorder()
    .fill()
    .bg("var(--bg-window)")
    .child(side)
    .child(main);

  opts.makeDriver(character, replySurface, cx.chrome);

  // Track the input-row prompt tint to focus / disabled state (classic
  // :focus-within / :has(:disabled) rules).
  input.onFocus(() => prompt.color(accent()));
  input.onBlur(() => prompt.color(fg(0.7)));

  return {
    root,
    focusInput: () => input.focus(),
    clearInput: () => input.clear(),
  };
}
