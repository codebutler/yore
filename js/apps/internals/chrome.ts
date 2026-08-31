// chrome.ts — Internals' shared classic-parity widget recipes: the old
// style.css's .mon-btn / .mon-iconbtn / .mon-bus-toolbar / .mon-*-detail-panel
// looks expressed as fluent builders, so every tab file shares one source of
// truth for the app's chrome. View-layer helpers only — no data-model code.

import {
  Box,
  untrack,
  RButton,
  CodeBlock,
  RIcon,
  RSearchField,
  Toolbar,
  accent,
  rAccent,
  rDanger,
  rForeground,
  computed,
  effect,
  signal,
  type ReadSignal,
  type Signal,
} from "../../../sdk/gui/toolkit.ts";

/** .mon-btn — the classic app button: 14px, 2px/10px padding, accent-.5
 *  border on an accent-.08 face, .22/.34 hover/press wash. */
export function monBtn(label: string): RButton {
  return new RButton()
    .text(label)
    .minW(0)
    .size(14)
    .padX(10)
    .padY(2)
    .border(rAccent(0.5))
    .bg(rAccent(0.08))
    .color(rForeground(0.9))
    .hover((s) => s.bg(rAccent(0.22)))
    .active((s) => s.bg(rAccent(0.34)));
}

/** .mon-btn-kill — the red destructive variant (margin-left 4px like the
 *  classic sibling spacing). */
export function monKillBtn(label: string): RButton {
  return monBtn(label)
    .border(rDanger(0.7))
    .bg(rDanger(0.12))
    .color(rDanger(0.95))
    .hover((s) => s.bg(rDanger(0.25)))
    .active((s) => s.bg(rDanger(0.4)));
}

/** .mon-iconbtn — a 24×24 bordered icon button (Pause/Clear). `active`
 *  (optional) drives the classic .is-active face (paused state). */
export function monIconBtn(
  iconName: string,
  tip: string,
  onClick: () => void,
  active?: ReadSignal<boolean>,
): RButton {
  const btn = new RButton()
    .minW(0)
    .w(24)
    .h(24)
    .p(0)
    .inlineFlex()
    .items("center")
    .justify("center")
    .flexNone()
    .size(14)
    .border(rAccent(0.5))
    .bg(rAccent(0.08))
    .color(rForeground(0.9))
    .hover((s) => s.bg(rAccent(0.22)))
    .active((s) => s.bg(rAccent(0.34)))
    .tooltip(tip)
    .child(new RIcon(iconName))
    .onClick(onClick);
  if (active) {
    btn.selected(active, (s) => s.bg(rAccent(0.28)).border(rAccent(0.85)));
  }
  return btn;
}

/** An icon button whose glyph + tooltip track a signal (the Pause/Resume
 *  toggle). The tooltip provider is wired once per text change. */
export function monToggleIconBtn(
  icon: ReadSignal<string>,
  tip: ReadSignal<string>,
  onClick: () => void,
  active: ReadSignal<boolean>,
): RButton {
  const glyph = new RIcon(icon.get());
  glyph.own(effect(() => glyph.name(icon.get())));
  const btn = new RButton()
    .minW(0)
    .w(24)
    .h(24)
    .p(0)
    .inlineFlex()
    .items("center")
    .justify("center")
    .flexNone()
    .size(14)
    .border(rAccent(0.5))
    .bg(rAccent(0.08))
    .color(rForeground(0.9))
    .hover((s) => s.bg(rAccent(0.22)))
    .active((s) => s.bg(rAccent(0.34)))
    .child(glyph)
    .onClick(onClick)
    .selected(active, (s) => s.bg(rAccent(0.28)).border(rAccent(0.85)));
  btn.own(effect(() => void btn.tooltip(tip.get())));
  return btn;
}

/** .mon-bus-toolbar / .mon-reg-toolbar — the OS toolbar strip. yore-toolbar
 *  owns the band chrome (min-height, gap, padding, accent border + tint). */
export function monToolbar(): Toolbar {
  return new Toolbar();
}

/** .mon-bus-filter — the OS search field, grown to fill the toolbar. The
 *  bound `value` signal keeps the classic normalized contract (trimmed +
 *  lowercased — the store matchers compare against lowercased fields). */
export function monFilterInput(placeholder: string, value: Signal<string>): RSearchField {
  // untrack the seed read: this helper is constructed inside a sub-tab's
  // bindWidget build, and a TRACKED read of `value` there subscribes the
  // whole sub-tab to the filter signal — rebuilding it (and dropping the
  // field's focus) on every keystroke.
  const raw = signal(untrack(() => value.get()));
  const field = new RSearchField(raw, { placeholder }).grow().minW(80).spellcheck(false);
  field.own(effect(() => value.set(raw.get().trim().toLowerCase())));
  return field;
}

/** The selectable log/property grid row shared by the Bus + Network views:
 *  pointer cursor + dotted hairline + hover wash + accent selection —
 *  ListRow's interaction recipe, but ListRow (a flexRow) can't participate
 *  in the shared grid column tracks these tables need, so the recipe lives
 *  once here and callers add their own gridCols/cells. */
export function monSelectableRow(on: ReadSignal<boolean>, pick: () => void): Box {
  return new Box()
    .padX(8)
    .cursor("pointer")
    .borderBottom(accent(0.12), 1, "dotted")
    .hover((s) => s.bg(accent(0.08)))
    .selected(on, (s) => s.bg(accent(0.18)))
    .onClick(pick);
}

/** .mon-bus-detail-panel / .mon-net-detail-panel — the payload <pre>:
 *  12px, accent-.06 face, pre-wrap + break-all; dim italic when showing
 *  the "(select …)" placeholder. */
export function detailPanel(text: ReadSignal<string>, isEmpty: ReadSignal<boolean>): CodeBlock {
  return new CodeBlock()
    .m(0)
    .scroll()
    .padY(8)
    .padX(10)
    .bg(rAccent(0.06))
    .border(rAccent(0.25))
    .size(12)
    .lineHeight(1.35)
    .preWrap()
    .wordBreak("break-all")
    .minW(0)
    .minH(0)
    .selectable()
    .bindText(text)
    .bindForeground(computed(() => (isEmpty.get() ? rForeground(0.45) : rForeground(0.85))))
    .bindItalic(isEmpty);
}
