// view.ts — the calculator view, on the GPUI-style toolkit. The engine (in
// ./engine.ts) publishes its state as signals; this view is built with typed
// fluent widgets that bind to those signals (Solid model — fine-grained,
// retained). No CSS anywhere; the app talks to its window only through the
// Window seam.

import { computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/window.ts";
import { Button } from "../../sdk/gui/button.ts";
import { Box } from "../../sdk/gui/box.ts";
import { Text } from "../../sdk/gui/text.ts";
import { Style } from "../../sdk/gui/style.ts";
import { accentColor as accent, foregroundColor as fg, fr } from "../../sdk/gui/widget.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { Engine, LAYOUT, type Key } from "./engine.ts";

// Shared by the desktop entry and the headless renderer hosts so they can't
// drift; lives here because those hosts must stay off the gui-app import graph.
export const CALC_FRAME_OPTIONS = { name: "Calc", noResize: true, noMaximize: true } as const;

// One keypad button, the original calculator look exactly: square 18px keys
// with no rounding. Plain keys ride the shared Button default wash (accent .1
// hover / .18 press — the default was taken FROM this design); operators sit at
// dim 0.07 and wash to 0.16; "=" sits at 0.18 and washes to 0.28; the pending
// operator is highlighted at 0.28 with bright text (a selected state that
// outranks hover/press).
// Each key is a retained element whose click dispatches the key's named
// action through the ViewContext (GPUI actions + cx.listener) — the same action
// the keymap fires on keydown — instead of calling the engine directly.
function keyView(eng: Engine, k: Key, cx: ViewCx, mobile: boolean): Button {
  const key = new Button()
    .text(k.label)
    .ariaLabel(k.label)
    .size(mobile ? 28 : 18)
    .rounded(0)
    .minW(0) // grid tracks own the width — no dialog minimum
    .padX(0)
    .padY(mobile ? 0 : 8)
    .onClick(cx.listener(() => cx.dispatch(k.label)));
  if (k.label === "=") {
    key
      .background(accent(0.18))
      .weight("bold")
      .hover(new Style().background(accent(0.28)))
      .active(new Style().background(accent(0.28)));
  }
  const op = k.op;
  if (op != null) {
    key
      .background(accent(0.07))
      .weight("bold")
      .hover(new Style().background(accent(0.16)))
      .active(new Style().background(accent(0.16)))
      .bindSelected(computed(() => eng.pending.get() === op))
      .selectedStyle(new Style().background(accent(0.28)).foreground(fg(1)));
  }
  if (k.span != null) key.colSpan(k.span);
  return key;
}

// Calc as a GPUI-shaped View (a setup function, run once under the View's
// ownership scope): the engine is adopted as an owned model (cx.new); every
// LAYOUT key is a named action; the keyboard keymap and the buttons both
// dispatch those actions. The display/keypad views bind to the engine's
// signals and update in place (no re-render).
function calcView(cx: ViewCx, engine: Engine, mobile: boolean): { root: Window } {
  const model = cx.new(engine); // GPUI cx.new — owned model
  const eng = model.peek();

  // Actions + keymap: each key label is an action running the engine method;
  // the keymap binds keyboard keys (and passes modifier chords through).
  const keymap: Record<string, string> = {};
  for (const k of LAYOUT) {
    cx.action(k.label, () => {
      k.run(eng);
    });
    for (const key of k.keys ?? []) keymap[key] = k.label;
  }
  cx.bindKeys(keymap);

  const display = new Text()
    .ariaLabel("Calculator display")
    .background(accent(0.04))
    .foreground(fg(0.9))
    .border(accent(0.3))
    .rounded(0)
    .padX(mobile ? 20 : 10)
    .padY(mobile ? 18 : 8)
    .minW(0)
    .textAlign("right")
    .size(mobile ? 40 : 26)
    .lineHeight(1.05)
    .displayFont()
    .nowrap()
    .bindText(eng.display);

  const keypad = new Box()
    .flow("grid")
    .gridColumns(4)
    .gap(mobile ? 8 : 4)
    .children(LAYOUT.map((k) => keyView(eng, k, cx, mobile)));

  const root = cx.window.title(CALC_FRAME_OPTIONS.name);
  root
    .gap(mobile ? 12 : 8)
    .p(mobile ? 12 : 10)
    .child(display)
    .child(keypad);
  if (mobile) {
    root.fill().flexCol().minH(0).padBSafeArea(12);
    keypad
      .grow()
      .minH(0)
      .gridRows(Array.from({ length: 5 }, () => fr(1)));
  } else {
    root.w(200);
  }
  return { root };
}

export function mountCalc(window: Window, engine: Engine, mobile = false): void {
  mountView(window, (cx) => calcView(cx, engine, mobile));
}
