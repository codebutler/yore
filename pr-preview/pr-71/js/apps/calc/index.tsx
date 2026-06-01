// Calculator (Phase 3) — a singleton Window with a reactive display + a 4-col
// keypad Grid of Buttons. The FIRST real app exercising v2 reactivity (c37b713f):
// the display Label takes an accessor child `{() => display()}` that re-renders
// on signal change; each operator key takes an accessor that re-highlights when
// it is the pending op. Pure arithmetic lives in engine.ts (bun-tested).
//
// Matches v1 js/apps/calc (style.css + template.html): 200px body, LCD display
// (Bitcount/VT323 26px, right-aligned, accent-tinted), 5×4 keypad. Operator
// glyphs are the calculator's key LABELS (content, like a real calculator's
// keys), not chrome icons. Emotion-only; no .cb-*/px- classes.
import { Window, Label, Button, Grid, createSignal } from "pc-ui";
import type { StyleObject } from "pc-ui";
import { createCalc } from "./engine.ts";

// v1 .calc-display — the LCD strip. It spans the FULL window width (Label is a
// <span>, inline by default — so block + width:100% to fill the body, matching
// v1; without it the display hugs its content in the top-left corner).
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
// v1 .calc-key geometry (full-width-in-cell, taller, 18px). The Button default
// variant already supplies the .calc-key look (bg-button + accent/0.4 border +
// accent/0.1 hover + accent/0.18 active).
const KEY: StyleObject = { padding: "8px 0", fontSize: "18px" };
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
    <Window title="Calc" width={224} height={300} singleton noResize noMaximize>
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
    </Window>
  );
}
