// Legacy DOM-backed reactive helpers.
//
// These bindings stay private while the remaining system chrome moves to the
// renderer-independent widget helpers. They intentionally work with the
// legacy toolkit Widget class and own real DOM children directly.

import { effect, root, onCleanup, mapArray, type ReadSignal } from "../reactive.ts";
import { DomWidgetRenderer } from "../../platform/renderer/dom-renderer.ts";
import { WidgetNode } from "../widget-kernel.ts";
import { Box } from "./legacy/box.ts";
import { Widget } from "./legacy/widget.ts";

type Dispose = () => void;

/** Build a keyed DOM-backed collection, preserving each legacy Widget by item
 * reference across updates. */
export function each<T, W extends Widget = Box>(
  items: ReadSignal<T[]>,
  render: (item: T) => Widget,
  host?: W,
): W {
  const box = host ?? (new Box() as Widget as W);
  box.own(
    root((dispose) => {
      // Per-item scope: onCleanup disposes that row's Widget when its
      // item leaves the list (or the whole list tears down).
      const rows = mapArray(
        () => items.get(),
        (item) => {
          const w = render(item);
          onCleanup(() => w.dispose());
          return w;
        },
      );
      // Re-assert child order on every change. appendChild MOVES an existing
      // node (cheap, state-preserving) and inserts new ones in list order;
      // removed rows already detached themselves via their onCleanup/dispose.
      effect(() => {
        box.reconcileChildren(rows());
      });
      return dispose;
    }),
  );
  return box;
}

// A render helper whose children are owned and disposed by the reactive scope
// around it, not by Widget.child(). Keeping this concrete owner private avoids
// exposing a second public child-composition API just for legacy renderers.
class ReactiveContent extends Box {
  setRenderedChild(child: Widget | WidgetNode): Dispose {
    this.node.replaceChildren();
    if (child instanceof WidgetNode) {
      const mounted = child.mount(new DomWidgetRenderer(), this.node);
      return () => mounted.dispose();
    }
    this.appendWidget(child);
    return () => child.dispose();
  }
}

/** Rebuild a single legacy DOM-backed child whenever a signal read by render
 * changes. */
export function bindWidget(render: () => Widget | WidgetNode): Box {
  const box = new ReactiveContent();
  let disposeCurrent: Dispose | null = null;
  box.own(
    effect(() => {
      disposeCurrent?.();
      disposeCurrent = box.setRenderedChild(render());
    }),
  );
  box.own(() => disposeCurrent?.());
  return box;
}
