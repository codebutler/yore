// The desktop's one focus ring: a 1px dashed accent rectangle drawn INSIDE a
// focused control, a pixel in from its border, so the control's own border
// stays as it is (the classic dotted focus rectangle, dashed). Every focus
// stop wears it — buttons, fields, lists, trees, tables, tabs — and both
// renderers draw it from here: a state says `focusRing: "inside"` and
// `resolveWidgetStyle` turns that into an outline against the widget's
// resolved border.
//
// It shows only when focus came by keyboard: Windows 2000's keyboard cues.
// A click focuses a control without ringing it (a button keeps the focus,
// so Space and Enter still work), and the next key that is not a modifier
// or a command chord brings the ring (`WidgetRenderer.keyboardUsed`, which
// the kernel calls for both renderers). A text field always shows it: a caret
// is always worth showing. A node marked `focusMark` (a multi-select tree's
// focus row, a table's cursor row) wears it while the focus stop around it
// does.
//
// "outside" is the one exception, for controls too small to hold a ring
// inside themselves: a check box or radio button (the ring goes round the
// box and its caption) and a slider (round the whole control). "none" says a
// focus stop shows its focus some other way (an inner editor's caret, a
// surrounding row's ring).

import type { FocusRingPlacement, OutlineState, PaintState, ThemeColor } from "./types.ts";

export type { FocusRingPlacement };

export const FOCUS_RING = {
  width: 1,
  pattern: "dashed",
  color: { token: "accent", opacity: 0.55 },
  /** Clear pixels between the ring and the control's border (inside), or
   *  its edge (outside). */
  gap: 1,
} as const satisfies {
  width: number;
  pattern: OutlineState["pattern"];
  color: ThemeColor;
  gap: number;
};

/** The widest border a resolved paint draws on any side. */
function borderWidth(paint: PaintState): number {
  return Math.max(
    0,
    ...[paint.border, paint.borderTop, paint.borderRight, paint.borderBottom, paint.borderLeft].map(
      (side) => side?.width ?? 0,
    ),
  );
}

/** The outline a focus ring placement draws on a widget whose resolved paint
 *  is `paint` ("none" draws none). */
export function focusRingOutline(
  placement: FocusRingPlacement,
  paint: PaintState = {},
): OutlineState | "none" {
  if (placement === "none") return "none";
  const { width, pattern, color, gap } = FOCUS_RING;
  // An outline covers [offset, offset + width] outward from the border box.
  const offset = placement === "outside" ? gap : -(borderWidth(paint) + gap + width);
  return { width, pattern, color, offset };
}
