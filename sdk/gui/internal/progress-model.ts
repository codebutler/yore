import type { ControlState } from "../../platform/renderer/types.ts";

/** Authoritative determinate/indeterminate Progress normalization. */
export function progressState(control: Readonly<ControlState>): {
  readonly max: number;
  readonly progress: number | null;
} {
  const authoredMax = control.max;
  const max =
    authoredMax !== undefined && Number.isFinite(authoredMax) && authoredMax > 0 ? authoredMax : 1;
  const progress =
    control.progress == null
      ? null
      : Number.isFinite(control.progress)
        ? Math.max(0, Math.min(max, control.progress))
        : 0;
  return { max, progress };
}
