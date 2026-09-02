import type { ReadSignal } from "./reactive.ts";
import { type RetainedNode } from "./retained.ts";
import { bindKeyed } from "./bind-keyed.ts";
import { Box } from "./widgets/box.ts";
import { Widget } from "./widgets/widget.ts";

/** Build a keyed retained collection using each value as its identity. */
export function each<T, THost extends Widget = Box>(
  source: ReadSignal<readonly T[]>,
  create: (value: T) => RetainedNode,
  host?: THost,
): THost {
  return bindKeyed(host ?? new Box(), source, (value) => value, create) as THost;
}
