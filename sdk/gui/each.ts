import type { ReadSignal } from "./reactive.ts";
import { type RetainedNode } from "./retained.ts";
import { bindKeyed } from "./bind-keyed.ts";
import { RBox } from "./widgets/box.ts";
import { RWidget } from "./widgets/widget.ts";

/** Build a keyed retained collection using each value as its identity. */
export function each<T, THost extends RWidget = RBox>(
  source: ReadSignal<readonly T[]>,
  create: (value: T) => RetainedNode,
  host?: THost,
): THost {
  return bindKeyed(host ?? new RBox(), source, (value) => value, create) as THost;
}
