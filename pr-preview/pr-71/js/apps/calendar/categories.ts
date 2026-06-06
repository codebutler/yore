// Fixed event-category palette (ported from v1 apps/calendar/categories.js).
// Each category has a stable key (persisted in the event record — DON'T rename),
// a label (editor + sidebar filter), and a color (month/week chips, the sidebar
// swatch). Pure data — no DOM / capability imports.

export interface Category {
  /** Stable key persisted on the event record. */
  key: string;
  /** Human label shown in the editor + sidebar filter. */
  label: string;
  /** Chip / swatch color (hex; bound to the --cal-chip-color hook at render). */
  color: string;
}

/** The catch-all category — also the fallback for an unknown/absent key. */
const OTHER: Category = { key: "other", label: "Other", color: "#6a7a85" };

/** The fixed palette, in display order (Other last). */
export const CATEGORIES: Category[] = [
  { key: "work", label: "Work", color: "#3a7dff" },
  { key: "personal", label: "Personal", color: "#2ca85f" },
  { key: "birthday", label: "Birthday", color: "#e26ab5" },
  { key: "holiday", label: "Holiday", color: "#c93a3a" },
  { key: "travel", label: "Travel", color: "#9a5cd1" },
  OTHER,
];

const BY_KEY = new Map(CATEGORIES.map((c) => [c.key, c]));

/** The category for a key, falling back to "other" for an unknown/absent key. */
export function categoryFor(key: string | undefined): Category {
  return (key != null ? BY_KEY.get(key) : undefined) ?? OTHER;
}

/** The chip/swatch color for a category key (falls back to "other"). */
export function categoryColor(key: string | undefined): string {
  return categoryFor(key).color;
}
