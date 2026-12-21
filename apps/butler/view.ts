// view.ts — Butler's toolkit window. The PlainTalk-style companion window: the
// left column holds the retained animated robot over the state label; the
// right column holds a retained reply surface over the chevron + input row.
// Playback-synced text reveal and stage directions update retained Span values;
// the toolkit composes the character and plays shared gesture keyframes.
//
// The character panel is a FIXED 120px decorative column (not a resizable
// SplitView) — matching the classic utility window; it's a fixed sprite, not a
// nav rail, so there's nothing to resize.

import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { computed } from "../../sdk/std/signal.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import {
  AssistantCharacter,
  Box,
  Button,
  Icon,
  TextArea,
  foregroundColor as fg,
  accentColor as accent,
  inputColor as bgInput,
  windowColor as bgWindow,
  transparentColor as transparent,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { ButlerStore } from "./store.ts";

export interface ButlerViewOpts {
  store: ButlerStore;
  onSend: (text: string) => void;
  onEscape: () => void;
  // Hand the retained character and reply surface to the controller.
  makeDriver: (character: AssistantCharacter, replySurface: Box, window: Window) => void;
}

export interface ButlerViewHandle {
  root: Window;
  focusInput(): void;
  clearInput(): void;
}

export function buildButlerView(
  window: Window,
  opts: ButlerViewOpts,
): MountedView<ButlerViewHandle> {
  return mountView(window, (cx) => butlerView(cx, opts));
}

function butlerView(cx: ViewCx, opts: ButlerViewOpts): ButlerViewHandle {
  const { store } = opts;
  const mobile = isMobile();

  // Character panel: fixed 120px left column on desktop; compact horizontal
  // header on mobile so the chat column has full viewport width to breathe.
  const character = new AssistantCharacter();
  const stateLabel = new Text()
    .size(12)
    .letterSpacing(0.05)
    .lineHeight(1)
    .foreground(fg(0.6))
    .align(mobile ? "left" : "center")
    .bindText(store.statusLabel);
  const side = mobile
    ? new Box()
        .flexRow()
        .flexNone()
        .items("center")
        .justify("start")
        .gap(10)
        .wFull()
        .padX(10)
        .padY(6)
        .borderBottom(fg(0.25))
        .child(character)
        .child(stateLabel)
    : new Box()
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

  const canSend = computed(() => store.inputEnabled.get() && !store.inputReadOnly.get());
  const submitInput = (): void => {
    if (!canSend.get()) return;
    opts.onSend(input.getValue());
  };

  const input = new TextArea()
    .rows(1)
    .placeholder("Enter query…")
    .spellcheck(false)
    .grow()
    .minW(0)
    .resize("none")
    .background(transparent())
    .noBorder()
    .padY(mobile ? 8 : 4)
    .lineHeight(1.3)
    .autoGrow(5)
    .bindEnabled(store.inputEnabled)
    .bindReadOnly(store.inputReadOnly)
    .focusStyle(new Style().focusRing("none"))
    .onKeys((event) => {
      if (event.kind !== "down") return;
      if (event.key === "Enter" && !event.modifiers.shift) {
        if (store.inputReadOnly.get()) return; // a turn is in flight
        opts.onSend(input.getValue());
        event.consume();
        return;
      }
      if (event.key === "Escape") {
        opts.onEscape();
        event.consume();
        return;
      }
    });

  const prompt = new Text()
    .style("inline")
    .flexNone()
    .foreground(fg(0.7))
    .child(new Icon("chevron-right"));
  const sendBtn = new Button("Send")
    .look("tool")
    .focusOnPress(false)
    .flexNone()
    .minH(mobile ? 36 : 24)
    .padX(mobile ? 12 : 8)
    .size(mobile ? 13 : 12)
    .ariaLabel("Send message")
    .bindEnabled(canSend)
    .onClick(submitInput);
  const inputRow = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(4)
    .padY(mobile ? 4 : 0)
    .background(bgInput())
    .focusWithin(new Style().focusRing())
    .child(prompt)
    .child(input)
    .child(sendBtn);

  const main = new Box().grow().flexCol().minW(0).minH(0).child(replySurface).child(inputRow);

  const root = cx.window;
  if (mobile) {
    root
      .flexCol()
      .items("stretch")
      .boxBorder()
      .fill()
      .background(bgWindow())
      .child(side)
      .child(main);
  } else {
    root
      .flexRow()
      .items("stretch")
      .boxBorder()
      .fill()
      .background(bgWindow())
      .child(side)
      .child(main);
  }

  opts.makeDriver(character, replySurface, cx.window);

  // Track the input-row prompt tint to focus / disabled state (classic
  // :focus-within / :has(:disabled) rules).
  input.onFocus(() => prompt.foreground(accent()));
  input.onBlur(() => prompt.foreground(fg(0.7)));

  return {
    root,
    focusInput: () => input.focus(),
    clearInput: () => input.clear(),
  };
}
