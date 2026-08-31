import { effect, root as ownerRoot, type ReadSignal } from "./reactive.ts";
import { RetainedKeyedChildren, RetainedNode } from "./retained.ts";

/** Reconcile keyed retained children without replacing stable widget identities. */
export function bindKeyed<T, K>(
  parent: RetainedNode,
  source: ReadSignal<readonly T[]>,
  key: (value: T) => K,
  create: (value: T) => RetainedNode,
): RetainedNode {
  const keyed = new RetainedKeyedChildren<T, K>();
  parent.own(keyed.dispose.bind(keyed));
  parent.own(
    effect(() => {
      parent.replaceChildren(
        keyed.reconcile(source.get(), key, (value) => {
          let node!: RetainedNode;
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
