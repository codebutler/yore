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
// these widgets read them with plain `var(...)` — no app stylesheet at all
// (the window chrome rides the system paper skin in sdk/gui/window-surface.ts's
// FRAME_CSS).

import {
  Window,
  Label,
  TextArea,
  computed,
  fg,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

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

export function buildStickyBody(chrome: WindowChrome, opts: StickyBodyOpts): StickyBodyHandle {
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
    .color("inherit")
    .size(13)
    .lineHeight(1.2)
    .bindHidden(computed(() => !opts.readOnly.get()));

  const area = new TextArea()
    .grow()
    .boxBorder()
    .noBorder()
    .resize("none")
    .padX(12)
    .padY(8)
    .font("'Comic Neue', cursive")
    .size(16)
    .lineHeight("1.5em")
    // Faint ruled lines (offset to align with the first text row) layered
    // over the paper color — a two-layer `background` shorthand (image
    // layer, then a plain-color final layer), the standard way to combine
    // a gradient with a solid fill in one declaration.
    .bg(
      "repeating-linear-gradient(to bottom, transparent 0, transparent calc(1.5em - 1px), " +
        "var(--sticky-line-color) calc(1.5em - 1px), var(--sticky-line-color) 1.5em) " +
        "0 8px repeat local, var(--sticky-paper)",
    )
    .color("inherit")
    .focusStyle((s) => s.outline("none"))
    .attr("spellcheck", "false")
    .bindAttr(
      "readonly",
      computed(() => (opts.readOnly.get() ? "" : null)),
    )
    .onInput(opts.onInput)
    .on("blur", () => opts.onBlur());

  const root = new Window(chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .bg("var(--sticky-paper)")
    .color("var(--sticky-ink)")
    .child(banner)
    .child(area);

  return {
    root,
    setValue: (v) => area.value(v),
    getValue: () => area.getValue(),
    focusEnd: () => {
      area.focus();
    },
    dispose: () => root.dispose(),
  };
}
