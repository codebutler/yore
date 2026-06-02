// Slot recipe for the taskbar clock — exact v1 parity values.
import { defineSlotRecipe } from "pc-ui";

/**
 * Taskbar clock slot recipe. Slots: root / time / date.
 * Call with no args to get the default merged style objects.
 */
export const clockRecipe = defineSlotRecipe({
  slots: ["root", "time", "date"],
  baseStyle: {
    root: {
      display: "inline-flex",
      alignItems: "center",
      flex: "0 0 auto",
      gap: "8px",
      padding: "0 10px",
      borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
      color: "rgb(var(--c-fg) / 0.85)",
      whiteSpace: "nowrap",
      userSelect: "none",
      cursor: "var(--cursor-pointer)",
    },
    time: {
      whiteSpace: "nowrap",
      fontWeight: "500",
    },
    date: {
      whiteSpace: "nowrap",
      color: "rgb(var(--c-fg) / 0.55)",
    },
  },
});
