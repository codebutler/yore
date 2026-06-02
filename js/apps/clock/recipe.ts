// Clock slot + cell recipes — exact v1 parity values (css/apps/clock/style.css).
// The layout slots resolve once; the calendar cell family is a state variant
// (normal / other-month / today) so a Cell picks its block by `state`.
import { defineSlotRecipe, defineRecipe } from "pc-ui";
import type { StyleObject } from "pc-ui";

// Backing canvas is 140px, displayed at 180px with a nearest-neighbor upscale
// (`image-rendering: pixelated`) for crunchy hands. The `@supports` fallback
// hands older Firefox `crisp-edges`, which it accepts where it rejects
// `pixelated` — the dual-declaration v1 wrote as two CSS lines.
const faceImageRendering: StyleObject = {
  imageRendering: "pixelated",
  "@supports not (image-rendering: pixelated)": { imageRendering: "crisp-edges" },
};

/**
 * Clock layout slots: body / face / digital / time / date / cal / calHead /
 * calTitle / dow / grid. Mobile (`@media (pointer: coarse)`) scales the face,
 * readout, and calendar up so the maximized window doesn't read half-empty —
 * the v2 equivalent of v1's `:host([mobile])` block.
 */
export const clockRecipe = defineSlotRecipe({
  slots: ["body", "face", "digital", "time", "date", "cal", "calHead", "calTitle", "dow", "grid"],
  baseStyle: {
    body: {
      padding: "12px 14px 14px",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: "8px",
      color: "rgb(var(--c-fg) / 0.9)",
      fontFamily: "'VT323', monospace",
      "@media (pointer: coarse)": {
        width: "100%",
        height: "100%",
        justifyContent: "space-around",
        padding: "24px 20px calc(24px + env(safe-area-inset-bottom))",
        gap: "18px",
      },
    },
    face: {
      width: "180px",
      height: "180px",
      display: "block",
      ...faceImageRendering,
      "@media (pointer: coarse)": { width: "min(78vw, 320px)", height: "min(78vw, 320px)" },
    },
    digital: { display: "flex", flexDirection: "column", alignItems: "center", lineHeight: "1.1" },
    time: {
      fontSize: "22px",
      color: "rgb(var(--c-accent) / 0.95)",
      letterSpacing: "0.05em",
      "@media (pointer: coarse)": { fontSize: "32px" },
    },
    date: {
      fontSize: "14px",
      color: "rgb(var(--c-fg) / 0.7)",
      letterSpacing: "0.04em",
      "@media (pointer: coarse)": { fontSize: "18px" },
    },
    cal: {
      width: "100%",
      borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
      paddingTop: "8px",
      "@media (pointer: coarse)": { maxWidth: "460px" },
    },
    calHead: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: "4px",
      fontSize: "14px",
      color: "rgb(var(--c-accent) / 0.9)",
      letterSpacing: "0.06em",
    },
    calTitle: { flex: "1 1 auto", textAlign: "center" },
    dow: {
      textAlign: "center",
      padding: "2px 0",
      color: "rgb(var(--c-accent) / 0.8)",
      fontSize: "11px",
      letterSpacing: "0.05em",
      "@media (pointer: coarse)": { fontSize: "14px" },
    },
    grid: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "1px", fontSize: "13px" },
  },
});

/**
 * Calendar nav button (prev / next month). Background + border + hover lift
 * from v1's `.clock-cal-nav`.
 */
export const navRecipe = defineRecipe({
  baseStyle: {
    flex: "0 0 auto",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    background: "var(--bg-button)",
    border: "1px solid rgb(var(--c-accent) / 0.5)",
    color: "rgb(var(--c-fg) / 0.85)",
    fontSize: "14px",
    lineHeight: "1",
    padding: "1px 6px",
    cursor: "var(--cursor-pointer)",
    "&:hover": { background: "rgb(var(--c-accent) / 0.15)" },
  },
});

/**
 * Calendar day cell. `state` picks the block: `normal` (in-month day),
 * `other` (leading/trailing days from an adjacent month, dimmed), `today`
 * (accent fill + dashed outline). Mobile bumps the size.
 */
export const cellRecipe = defineRecipe({
  baseStyle: {
    textAlign: "center",
    padding: "2px 0",
    "@media (pointer: coarse)": { fontSize: "16px", padding: "8px 0" },
  },
  variants: {
    normal: {},
    other: { color: "rgb(var(--c-fg) / 0.3)" },
    today: {
      background: "rgb(var(--c-accent) / 0.25)",
      color: "rgb(var(--c-accent) / 1)",
      outline: "1px dashed rgb(var(--c-accent) / 0.6)",
    },
  },
  defaultProps: { variant: "normal" },
});
