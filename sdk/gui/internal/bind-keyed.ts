import { effect, root as ownerRoot, type ReadSignal } from "../../std/signal.ts";
import { KeyedChildren, WidgetNode } from "../widget-kernel.ts";

/** Reconcile keyed retained children without replacing stable widget identities. */
export function bindKeyed<T>(
  parent: WidgetNode,
  source: ReadSignal<readonly T[]>,
  key: (value: T) => unknown,
  create: (value: T) => WidgetNode,
): WidgetNode {
  const keyed = new KeyedChildren<T, unknown>();
  parent.own(keyed.dispose.bind(keyed));
  parent.own(
    effect(() => {
      parent.replaceChildren(
        keyed.reconcile(source.get(), key, (value) => {
          let node!: WidgetNode;
          let dispose!: () => void;
          ownerRoot((scopeDispose) => {
            dispose = scopeDispose;
            node = create(value);
          });
          return { node, dispose };
        }),
      );
    }),
  );
  return parent;
}
