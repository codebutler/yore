import { effect } from "./reactive.ts";
import { RetainedNode } from "./retained.ts";
import { RBox } from "./widgets/box.ts";

/** Replace one owned retained child whenever the setup signal dependencies change. */
export function bindRetained(render: () => RetainedNode): RBox {
  const slot = new RBox();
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
