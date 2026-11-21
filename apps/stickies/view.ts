// Stickies body view — the toolkit widgets for ONE sticky window's content
// (the read-only banner + the note textarea). Everything ELSE about a
// sticky (mounting, geometry persistence, the color/pin/rename/delete
// context menu, dual-adopted window CSS) is window lifecycle driven by
// index.ts (DOM-free) + stickies-window.ts (also DOM-free, over the
// focused platform seams) — this file only builds the body and exposes a
// small imperative handle for index.ts to drive.
//
// Colors: the paper/ink/line custom properties (--sticky-paper,
// --sticky-ink, --sticky-line-color) are set INLINE on the window HOST
// by stickies-window.ts (palette data in colors.ts) and inherit through
// the shadow boundary for free (custom properties cross shadow roots), so
// the renderer's opaque paper/ruled-note recipes consume them after inheritance
// crosses the shadow boundary — no app stylesheet at all (the window window
// rides the system paper skin in sdk/gui/window-surface.ts's FRAME_CSS).

import { computed, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  TextArea,
  Text,
  accentColor as accent,
  foregroundColor as fg,
  px,
  transparentColor,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";

export type StickyBodyHandle = MountedView<StickyBodyViewControls>;

interface StickyBodyViewControls {
  root: Window;
  setValue(v: string): void;
  getValue(): string;
  focusEnd(): void;
}

export interface StickyBodyOpts {
  readOnly: ReadSignal<boolean>;
  onInput: (value: string) => void;
  onBlur: () => void;
  mobileCard?: {
    label: ReadSignal<string>;
    onPrevious: () => void;
    onNext: () => void;
    onClose: () => unknown;
  };
}

function stickyBodyView(cx: ViewCx, opts: StickyBodyOpts): StickyBodyViewControls {
  const banner = new Text()
    .text("Read only")
    .flexNone()
    .padX(10)
    .padY(4)
    // fg-tinted wash, not raw black: the sticky paper flips DARK in dark
    // mode (--sticky-paper, style.css), so the banner tint must flip with
    // the theme to stay visible on the dark paper.
    .background(fg(0.08))
    .borderBottom(fg(0.2))
    .size(13)
    .lineHeight(1.2)
    .bindHidden(computed(() => !opts.readOnly.get()));

  const area = new TextArea()
    .ruledNote()
    .spellcheck(false)
    .bindReadOnly(opts.readOnly)
    .onInput(opts.onInput)
    .onBlur(() => {
      opts.onBlur();
    });

  const root = cx.window;
  root.flexCol().fill().paperSkin();
  if (opts.mobileCard) {
    const card = opts.mobileCard;
    const cardButton = (icon: string, label: string, onClick: () => unknown) =>
      new Button()
        .look("icon")
        .icon(icon)
        .iconSize(16)
        .ariaLabel(label)
        .tooltip(label)
        .w(36)
        .h(36)
        .flexNone()
        .rounded(0)
        .background(accent(0.22))
        .border(accent(0.75))
        .foreground(accent())
        .onClick(onClick);
    root.child(
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .padX(8)
        .padY(5)
        .flexNone()
        .borderBottom(accent(0.75))
        .repeatingLinearGradient(0, [
          { color: transparentColor(), position: px(0) },
          { color: transparentColor(), position: px(1) },
          { color: accent(0.5), position: px(1) },
          { color: accent(0.5), position: px(2) },
        ])
        .child(
          new Box()
            .flexRow()
            .items("center")
            .grow()
            .minW(0)
            .child(
              new Text()
                .bindText(card.label)
                .inlineFlex()
                .maxW("100%")
                .ellipsis()
                .font("'VT323', monospace")
                .size(18)
                .uppercase()
                .padX(6)
                .background(accent(0.22))
                .foreground(accent()),
            ),
        )
        .child(cardButton("chevron-left", "Previous sticky", card.onPrevious))
        .child(cardButton("chevron-right", "Next sticky", card.onNext))
        .child(cardButton("close", "Close sticky", card.onClose)),
    );
  }
  root.child(banner).child(area);

  return {
    root,
    setValue: (v) => area.value(v),
    getValue: () => area.getValue(),
    focusEnd: () => {
      area.focus();
    },
  };
}

export function buildStickyBody(window: Window, opts: StickyBodyOpts): StickyBodyHandle {
  return mountView(window, (cx) => stickyBodyView(cx, opts));
}
