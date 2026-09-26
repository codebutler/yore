import { effect } from "../../std/signal.ts";
import { WidgetNode } from "../widget-kernel.ts";
import { Box } from "./widgets/box.ts";

/** Replace one owned widget child whenever the setup signal dependencies change. */
export function bindWidget(render: () => WidgetNode): Box {
  const slot = new Box();
  let current: WidgetNode | null = null;
  slot.own(
    effect(() => {
      current?.dispose();
      current = render();
      slot.replaceChildren([current]);
    }),
  );
  return slot;
}
