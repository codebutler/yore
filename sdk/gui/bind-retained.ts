import { effect } from "./reactive.ts";
import { WidgetNode } from "./retained.ts";
import { Box } from "./widgets/box.ts";

/** Replace one owned retained child whenever the setup signal dependencies change. */
export function bindRetained(render: () => WidgetNode): Box {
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
