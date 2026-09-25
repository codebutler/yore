import type { ReadSignal } from "../std/signal.ts";
import { type WidgetNode } from "./widget-kernel.ts";
import { bindKeyed } from "./bind-keyed.ts";
import { Box } from "./widgets/box.ts";
import { Widget } from "./widgets/widget.ts";

/** Build a keyed widget collection using each value as its identity. */
export function each<T, THost extends Widget = Box>(
  source: ReadSignal<readonly T[]>,
  create: (value: T) => WidgetNode,
  host?: THost,
): THost {
  return bindKeyed(host ?? new Box(), source, (value) => value, create) as THost;
}
