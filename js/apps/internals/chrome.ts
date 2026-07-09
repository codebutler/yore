// chrome.ts — Internals' shared classic-parity widget recipes: the old
// style.css's .mon-btn / .mon-iconbtn / .mon-bus-toolbar / .mon-*-detail-panel
// looks expressed as fluent builders, so every tab file shares one source of
// truth for the app's chrome. View-layer helpers only — no data-model code.

import {
  Box,
  Button,
  CodeBlock,
  Icon,
  Input,
  accent,
  fg,
  computed,
  effect,
  type ReadSignal,
  type Signal,
} from "../../../sdk/gui/toolkit.ts";

/** .mon-btn — the classic app button: 14px, 2px/10px padding, accent-.5
 *  border on an accent-.08 face, .22/.34 hover/press wash. */
export function monBtn(label: string): Button {
  return new Button(label)
    .minW(0)
    .size(14)
    .padX(10)
    .padY(2)
    .border(accent(0.5))
    .bg(accent(0.08))
    .color(fg(0.9))
    .hover((s) => s.bg(accent(0.22)))
    .active((s) => s.bg(accent(0.34)));
}

/** .mon-btn-kill — the red destructive variant (margin-left 4px like the
 *  classic sibling spacing). */
export function monKillBtn(label: string): Button {
  return monBtn(label)
    .border("rgb(220 80 80 / 0.7)")
    .bg("rgb(220 80 80 / 0.12)")
    .color("rgb(220 80 80 / 0.95)")
    .hover((s) => s.bg("rgb(220 80 80 / 0.25)"))
    .active((s) => s.bg("rgb(220 80 80 / 0.4)"));
}

/** .mon-iconbtn — a 24×24 bordered icon button (Pause/Clear). `active`
 *  (optional) drives the classic .is-active face (paused state). */
export function monIconBtn(
  iconName: string,
  tip: string,
  onClick: () => void,
  active?: ReadSignal<boolean>,
): Button {
  const btn = new Button()
    .minW(0)
    .w(24)
    .h(24)
    .p(0)
    .inlineFlex()
    .items("center")
    .justify("center")
    .flexNone()
    .size(14)
    .border(accent(0.5))
    .bg(accent(0.08))
    .color(fg(0.9))
    .hover((s) => s.bg(accent(0.22)))
    .active((s) => s.bg(accent(0.34)))
    .tooltip(tip)
    .child(new Icon(iconName))
    .onClick(onClick);
  if (active) {
    btn.selected(active, (s) => s.bg(accent(0.28)).border(accent(0.85)));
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
): Button {
  const glyph = new Icon(icon.get());
  glyph.own(effect(() => glyph.name(icon.get())));
  const btn = new Button()
    .minW(0)
    .w(24)
    .h(24)
    .p(0)
    .inlineFlex()
    .items("center")
    .justify("center")
    .flexNone()
    .size(14)
    .border(accent(0.5))
    .bg(accent(0.08))
    .color(fg(0.9))
    .hover((s) => s.bg(accent(0.22)))
    .active((s) => s.bg(accent(0.34)))
    .child(glyph)
    .onClick(onClick)
    .selected(active, (s) => s.bg(accent(0.28)).border(accent(0.85)));
  btn.own(effect(() => void btn.tooltip(tip.get())));
  return btn;
}

/** .mon-bus-toolbar / .mon-reg-toolbar — the accent-tinted header strip. */
export function monToolbar(): Box {
  return new Box()
    .flexRow()
    .items("center")
    .flexNone()
    .gap(6)
    .padX(8)
    .padY(4)
    .bg(accent(0.08))
    .borderBottom(accent(0.3));
}

/** .mon-bus-filter — a bare input (base.css supplies the OS control face,
 *  exactly what the classic <input type=text class=mon-bus-filter> painted)
 *  that grows to fill the toolbar. */
export function monFilterInput(placeholder: string, value: Signal<string>): Input {
  return new Input({ bare: true })
    .grow()
    .minW(80)
    .placeholder(placeholder)
    .attr("spellcheck", "false")
    .onInput((v) => value.set(v.trim().toLowerCase()));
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
    .bg(accent(0.06))
    .border(accent(0.25))
    .size(12)
    .lineHeight(1.35)
    .preWrap()
    .wordBreak("break-all")
    .minW(0)
    .minH(0)
    .cls("cb-selectable")
    .bindText(text)
    .bindStyle(
      "color",
      computed(() => (isEmpty.get() ? fg(0.45) : fg(0.85))),
    )
    .bindStyle(
      "font-style",
      computed(() => (isEmpty.get() ? "italic" : "normal")),
    );
}

/** .cb-detail-split — the base.css master/detail grid (log + payload pane). */
export function detailSplit(list: Box, detail: CodeBlock): Box {
  return new Box().cls("cb-detail-split").child(list).child(detail);
}
