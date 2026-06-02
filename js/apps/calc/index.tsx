// Calculator (Phase 3) — a singleton Window with a reactive display + a 4-col
// keypad Grid of Buttons. The FIRST real app exercising v2 reactivity (c37b713f):
// the display Label takes an accessor child `{() => display()}` that re-renders
// on signal change; each operator key takes an accessor that re-highlights when
// it is the pending op. Pure arithmetic lives in engine.ts (bun-tested).
//
// PIXEL PARITY with v1 js/apps/calc (style.css + template.html): the v1 calc is
// a shrink-to-fit window (mountWindow with noResize + no width/height) that ends
// up 202×291 — a 20px titlebar over a 200px-wide `.calc-body` (padding 10, gap 8)
// holding the LCD display strip + a 4×4(+0/.=) key grid (gap 4, 42×36 cells). v2
// reproduces that exactly: the Window is sized to v1's measured 202×291 with a
// zero-pad body, and an inner VStack mirrors `.calc-body` (200px, pad 10, gap 8).
// Operator glyphs are the calculator's key LABELS (content), not chrome icons.
import { Window, Label, Button, Grid, VStack } from "pc-ui";
import { createSignal } from "solid";
import type { StyleObject } from "pc-ui";
import { createCalc } from "./engine.ts";

// v1 `.calc-body`: the fixed 200px column inside the (zero-pad) window body —
// padding 10, gap 8, flex column. Window bodyPadding=0 puts this flush to the
// 1px frame border, matching v1 (where cb-body has no padding and .calc-body
// supplies the 10px inset).
const CALC_BODY: StyleObject = {
  width: "200px",
  padding: "10px",
  gap: "8px",
  boxSizing: "border-box",
};

// v1 `.calc-display` — the LCD strip. Label is a <span> (inline by default), so
// block + width:100% fills the .calc-body column (→ 180px after padding), exactly
// like v1's full-width display.
const DISPLAY_STYLE: StyleObject = {
  display: "block",
  width: "100%",
  boxSizing: "border-box",
  fontFamily: '"Bitcount Single Ink", "VT323", monospace',
  fontSize: "26px",
  lineHeight: "1.05",
  textAlign: "right",
  padding: "8px 10px",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "rgb(var(--c-accent) / 0.04)",
  color: "rgb(var(--c-fg) / 0.9)",
  overflow: "hidden",
  whiteSpace: "nowrap",
  minWidth: "0",
};
// v1 `.calc-key`: font 18px, padding 8px 0, 1px accent/0.4 border, bg-button. The
// Button default variant already supplies the border/bg/hover/active; KEY only
// overrides the v1 geometry (full-width-in-cell, 8px 0 padding, 18px) and clears
// the recipe's min-height so the cell height comes purely from padding + line
// (→ the v1-measured 36px). lineHeight 18px matches v1 exactly.
const KEY: StyleObject = {
  padding: "8px 0",
  fontSize: "18px",
  minHeight: "0",
  width: "100%",
  lineHeight: "18px",
};
const OP_BG = "rgb(var(--c-accent) / 0.07)"; // .calc-key--op
const OP_PENDING_BG = "rgb(var(--c-accent) / 0.28)"; // .calc-key--op.is-pending
const EQ_BG = "rgb(var(--c-accent) / 0.18)"; // .calc-key--eq

export function App() {
  const calc = createCalc();
  const [display, setDisplay] = createSignal(calc.display());
  const [pending, setPending] = createSignal(calc.activeOp());
  const sync = (): void => {
    setDisplay(calc.display());
    setPending(calc.activeOp());
  };

  const digit = (d: string) =>
    Button({ style: KEY, onClick: () => { calc.input(d); sync(); }, children: d });
  const action = (label: string, fn: () => void) =>
    Button({ style: KEY, onClick: () => { fn(); sync(); }, children: label });
  // Operator key — an accessor child so it re-renders (highlight) when pending
  // flips to / from this op (v1 .calc-key--op.is-pending).
  const op = (o: string, label: string) => () =>
    Button({
      style: {
        ...KEY,
        fontWeight: "600",
        background: pending() === o ? OP_PENDING_BG : OP_BG,
        ...(pending() === o ? { color: "rgb(var(--c-fg))" } : {}),
      },
      onClick: () => { calc.op(o); sync(); },
      children: label,
    });

  return (
    <Window title="Calc" width={202} height={291} bodyPadding={0} singleton noResize noMaximize>
      <VStack style={CALC_BODY}>
        <Label style={DISPLAY_STYLE}>{() => display()}</Label>
        <Grid columns={4} gap={4}>
          {action("C", () => calc.clear())}
          {action("±", () => calc.negate())}
          {action("%", () => calc.percent())}
          {op("/", "÷")}
          {digit("7")}
          {digit("8")}
          {digit("9")}
          {op("*", "×")}
          {digit("4")}
          {digit("5")}
          {digit("6")}
          {op("-", "−")}
          {digit("1")}
          {digit("2")}
          {digit("3")}
          {op("+", "+")}
          {Button({ style: { ...KEY, gridColumn: "span 2" }, onClick: () => { calc.input("0"); sync(); }, children: "0" })}
          {action(".", () => calc.dot())}
          {Button({ style: { ...KEY, fontWeight: "600", background: EQ_BG }, onClick: () => { calc.equals(); sync(); }, children: "=" })}
        </Grid>
      </VStack>
    </Window>
  );
}
