import type { ControlState } from "../../platform/renderer/types.ts";

/** Authoritative determinate/indeterminate Progress normalization. */
export function progressState(control: Readonly<ControlState>): {
  readonly max: number;
  readonly progress: number | null;
} {
  const max = Number.isFinite(control.max) && control.max! > 0 ? control.max! : 1;
  const progress =
    control.progress == null
      ? null
      : Number.isFinite(control.progress)
        ? Math.max(0, Math.min(max, control.progress))
        : 0;
  return { max, progress };
}
