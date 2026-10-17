import type { PaintState } from "./types.ts";

export const CHECK_CONTROL_DEFAULTS = {
  size: 14,
  mark: 12,
  gap: 6,
  radioDot: 6,
  borderOpacity: 0.5,
  checkedBorderOpacity: 0.85,
  disabledOpacity: 0.5,
  focusOpacity: 0.6,
  /** The checked box's mark (an icon name) and its pop-in. */
  checkIcon: "check",
  markTransitionMs: 60,
  /** Where the box sits on a line of text, in em (CSS vertical-align). */
  lineAlign: -0.15,
} as const;

export function checkControlPaint(
  checked: boolean,
  enabled: boolean,
  focusVisible: boolean,
): PaintState {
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
    ...(focusVisible
      ? {
          outline: {
            width: 1,
            offset: 1,
            pattern: "solid" as const,
            color: { token: "accent" as const, opacity: CHECK_CONTROL_DEFAULTS.focusOpacity },
          },
        }
      : {}),
  };
}
