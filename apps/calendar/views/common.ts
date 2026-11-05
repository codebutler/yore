// Shared pure helpers for the calendar grid/list views (month/week/day/
// agenda). DOM-free — widget construction happens in the individual view
// files themselves; this module only carries data shapes + tiny pure
// functions two or more of them need. Kept dependency-light so it stays
// importable headless like the rest of the calendar's .js services.

/** The event-instance shape the view builders read. Store records + expanded
 *  recurrence instances both satisfy this (expandEvents adds parentId /
 *  originalStart on top of the base fields) — kept loose (index signature)
 *  since the underlying store is plain untyped JS. */
export interface CalEvent {
  id?: string;
  parentId?: string;
  title?: string;
  location?: string;
  category?: string;
  allDay?: boolean;
  dtStart: number;
  dtEnd: number;
  originalStart?: number;
  recur?: unknown;
  exdates?: number[];
  overrides?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Brighten a "#rrggbb" hex color toward white by `amt` (0..1) — the widget
 *  equivalent of the classic CSS `.cal-*-event:hover { filter:
 *  brightness(1.15) }` treatment. Toolkit state-layer refinements
 *  (`.hover(s => …)`) are captured as static literals per widget instance
 *  (see toolkit.ts's `capture` doc comment), so the brightened color is
 *  computed once at construction time instead of expressed as a filter. */
export function brighten(hex: string, amt = 0.15): string {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  const [, red, green, blue] = m ?? [];
  if (!red || !green || !blue) return hex;
  const up = (h: string): string => {
    const v = parseInt(h, 16);
    return Math.min(255, Math.round(v + (255 - v) * amt))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${up(red)}${up(green)}${up(blue)}`;
}
