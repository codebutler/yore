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
import {
  RWindow as Window,
  RAssistantCharacter as AssistantCharacter,
  RBox as Box,
  RLabel as Label,
  RIcon as Icon,
  RSpan as Span,
  RTextArea as TextArea,
  rForeground as fg,
  rAccent as accent,
  rInput as bgInput,
  rWindow as bgWindow,
  rTransparent as transparent,
  type RWidget as Widget,
} from "../../../sdk/gui/toolkit.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import type { ButlerStore } from "./store.ts";

export interface ButlerViewOpts {
  store: ButlerStore;
  onSend: (text: string) => void;
  onEscape: () => void;
  // Hand the retained character and reply surface to the controller.
  makeDriver: (character: AssistantCharacter, replySurface: Box, chrome: WindowChrome) => void;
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
  const character = new AssistantCharacter();
  const stateLabel = new Label()
    .size(12)
    .letterSpacing(0.05)
    .lineHeight(1)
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
    .child(character)
    .child(stateLabel);

  // Right column: retained reply scroller over the input row.
  const replySurface = new Box()
    .grow()
    .minH(0)
    .boxBorder()
    .scrollY()
    .preWrap()
    .wrapAnywhere()
    .padX(8)
    .padY(8)
    .borderBottom(fg(0.25))
    .selectable();

  const input = new TextArea()
    .rows(1)
    .placeholder("Enter query…")
    .spellcheck(false)
    .grow()
    .minW(0)
    .resize("none")
    .bg(transparent())
    .borderNone()
    .padY(4)
    .lineHeight(1.3)
    .autoGrow(5)
    .bindDisabled(store.inputDisabled)
    .bindReadOnly(store.inputReadOnly)
    .focusStyle((style) => style.outline(transparent(), 0))
    .onKey((event) => {
      if (event.kind !== "down") return;
      if (event.key === "Enter" && !event.modifiers.shift) {
        if (store.inputReadOnly.get()) return; // a turn is in flight
        opts.onSend(input.getValue());
        return { type: "consume" };
      }
      if (event.key === "Escape") {
        opts.onEscape();
        return { type: "consume" };
      }
    });

  const prompt = new Span().flexNone().color(fg(0.7)).child(new Icon("chevron-right"));
  const inputRow = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(4)
    .bg(bgInput())
    .child(prompt)
    .child(input);

  const main = new Box().grow().flexCol().minW(0).child(replySurface).child(inputRow);

  const root = new Window(cx.chrome)
    .flexRow()
    .items("stretch")
    .boxBorder()
    .fill()
    .bg(bgWindow())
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
