// Stickies body view — the toolkit widgets for ONE sticky window's content
// (the read-only banner + the note textarea). Everything ELSE about a
// sticky (mounting, geometry persistence, the color/pin/rename/delete
// context menu, dual-adopted chrome CSS) is window lifecycle driven by
// index.ts (DOM-free) + stickies-window.ts (also DOM-free, over the
// sdk/platform/dom.ts seams) — this file only builds the body and exposes a
// small imperative handle for index.ts to drive.
//
// Colors: the paper/ink/line custom properties (--sticky-paper,
// --sticky-ink, --sticky-line-color) are set INLINE on the window HOST
// by stickies-window.ts (palette data in colors.ts) and inherit through
// the shadow boundary for free (custom properties cross shadow roots), so
// the renderer's opaque paper/ruled-note recipes consume them after inheritance
// crosses the shadow boundary — no app stylesheet at all (the window chrome
// rides the system paper skin in sdk/gui/window-surface.ts's FRAME_CSS).

import { computed, type ReadSignal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import {
  RWindow as Window,
  RLabel as Label,
  RTextArea as TextArea,
  rForeground as fg,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface StickyBodyHandle {
  root: Window;
  setValue(v: string): void;
  getValue(): string;
  focusEnd(): void;
  dispose(): void;
}

export interface StickyBodyOpts {
  readOnly: ReadSignal<boolean>;
  onInput: (value: string) => void;
  onBlur: () => void;
}

function stickyBodyView(cx: ViewCx, opts: StickyBodyOpts): Omit<StickyBodyHandle, "dispose"> {
  const banner = new Label()
    .text("Read only")
    .flexNone()
    .padX(10)
    .padY(4)
    // fg-tinted wash, not raw black: the sticky paper flips DARK in dark
    // mode (--sticky-paper, style.css), so the banner tint must flip with
    // the theme to stay visible on the dark paper.
    .bg(fg(0.08))
    .borderBottom(fg(0.2))
    .size(13)
    .lineHeight(1.2)
    .bindHidden(computed(() => !opts.readOnly.get()));

  const area = new TextArea()
    .ruledNote()
    .spellcheck(false)
    .bindReadOnly(opts.readOnly)
    .onInput(opts.onInput)
    .onBlur(() => opts.onBlur());

  const root = new Window(cx.chrome).flexCol().fill().paperSkin().child(banner).child(area);

  return {
    root,
    setValue: (v) => area.value(v),
    getValue: () => area.getValue(),
    focusEnd: () => {
      area.focus();
    },
  };
}

export function buildStickyBody(chrome: WindowChrome, opts: StickyBodyOpts): StickyBodyHandle {
  return mountView(chrome, (cx) => stickyBodyView(cx, opts));
}
