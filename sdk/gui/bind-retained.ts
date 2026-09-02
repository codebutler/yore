import { effect } from "./reactive.ts";
import { RetainedNode } from "./retained.ts";
import { Box } from "./widgets/box.ts";

/** Replace one owned retained child whenever the setup signal dependencies change. */
export function bindRetained(render: () => RetainedNode): Box {
  const slot = new Box();
  let current: RetainedNode | null = null;
  slot.own(
    effect(() => {
      current?.dispose();
      current = render();
      slot.replaceChildren([current]);
    }),
  );
  return slot;
}
