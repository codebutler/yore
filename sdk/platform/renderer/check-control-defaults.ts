import type { BorderState, PaintState, ThemeColor } from "./types.ts";

export const CHECK_CONTROL_DEFAULTS = {
  size: 14,
  mark: 12,
  gap: 6,
  radioDot: 6,
  borderOpacity: 0.5,
  checkedBorderOpacity: 0.85,
  disabledOpacity: 0.5,
  /** The checked box's mark (an icon name) and its pop-in. */
  checkIcon: "check",
  markTransitionMs: 60,
  /** Where the box sits on a line of text, in em (CSS vertical-align). */
  lineAlign: -0.15,
} as const;

export interface CheckControlPaint extends PaintState {
  readonly background: ThemeColor;
  readonly border: BorderState;
}

/** The box's paint. Its focus ring is the control's own (`focus-ring.ts`,
 *  round the box and its caption), not the box's. */
export function checkControlPaint(checked: boolean, enabled: boolean): CheckControlPaint {
  return {
    background: { token: "input" },
    border: {
      width: 1,
      pattern: "solid",
      color: {
        token: "accent",
        opacity: checked
          ? CHECK_CONTROL_DEFAULTS.checkedBorderOpacity
          : CHECK_CONTROL_DEFAULTS.borderOpacity,
      },
    },
    ...(enabled || checked ? {} : { opacity: CHECK_CONTROL_DEFAULTS.disabledOpacity }),
  };
}
