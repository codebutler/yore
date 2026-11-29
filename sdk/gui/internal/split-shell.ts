// The retained view of one split node: a row or column of slots with a
// draggable divider between each pair. Shared by DockLayout and the document
// grid. It owns live sizing — a divider drag moves the slots only, and the
// owner hears the settled sizes once, on release or a key step (`onCommit`)
// — under the tree's size policy (split-tree.ts). It knows nothing about what
// fills a slot: the owner places each child (`fill`), so it can move a
// retained widget in only once the new slot is live.

import { createSplitDivider, type SplitDivider } from "./split-divider.ts";
import { requiredItem } from "../../std/array.ts";
import {
  isPixelSplit,
  type SplitAxis,
  type SplitLeaf,
  type SplitNode,
  type SplitSizePolicy,
  type SplitTree,
} from "./split-tree.ts";
import { Box } from "./widgets/box.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { type Widget, accentColor, px } from "./widgets/widget.ts";

export interface SplitShell<L extends SplitLeaf> {
  readonly kind: "split";
  node: SplitNode<L>;
  readonly widget: Box;
  readonly slots: Box[];
  readonly dividers: SplitDivider[];
  /** The live sizes, ahead of the model during a divider drag. */
  sizes: number[];
}

export interface SplitShellOptions<L extends SplitLeaf> {
  readonly policy: SplitSizePolicy<L>;
  /** The separators' accessible name. */
  readonly label: string;
  /** The smallest extent `node` may take along `axis`, in pixels. */
  minExtent(node: SplitTree<L>, axis: SplitAxis): number;
  /** A divider drag or key step settled; `shell.sizes` holds the result. */
  onCommit(shell: SplitShell<L>): void;
}

/** Build the shell for `node`. `fill(slot, index)` places child `index` —
 *  directly, or later once the slot is live. */
export function createSplitShell<L extends SplitLeaf>(
  node: SplitNode<L>,
  options: SplitShellOptions<L>,
  fill: (slot: Box, index: number) => void,
): SplitShell<L> {
  const widget = new Box().grow().minW(0).minH(0);
  if (node.axis === "x") widget.flexRow().items("stretch");
  else widget.flexCol().items("stretch");
  const shell: SplitShell<L> = {
    kind: "split",
    node,
    widget,
    slots: [],
    dividers: [],
    sizes: [...node.sizes],
  };
  const parts: Widget[] = [];
  node.children.forEach((_child, index) => {
    const slot = new Box().flexCol().items("stretch").minW(0).minH(0);
    fill(slot, index);
    shell.slots.push(slot);
    if (index > 0) {
      const divider = buildDivider(shell, index - 1, options);
      shell.dividers.push(divider);
      parts.push(divider.handle);
    }
    parts.push(slot);
  });
  widget.children(parts);
  applySplitSizes(shell, options.policy);
  return shell;
}

/** Reuse a live shell for `node` when it has the same axis and its slots
 *  already hold `children` in order — an activated tab or a resize elsewhere
 *  kept the shape: take the node and its sizes in place. */
export function adoptSplitShell<L extends SplitLeaf>(
  shell: SplitShell<L>,
  node: SplitNode<L>,
  children: readonly Widget[],
  policy: SplitSizePolicy<L>,
): boolean {
  if (shell.node.axis !== node.axis || shell.slots.length !== children.length) return false;
  if (!shell.slots.every((slot, index) => requiredItem(children, index).parent === slot))
    return false;
  shell.node = node;
  shell.sizes = [...node.sizes];
  applySplitSizes(shell, policy);
  return true;
}

/** Lay the slots out from `shell.sizes` and publish each divider's value. */
export function applySplitSizes<L extends SplitLeaf>(
  shell: SplitShell<L>,
  policy: SplitSizePolicy<L>,
): void {
  const node = shell.node;
  const pixel = isPixelSplit(node, policy);
  const total = shell.sizes.reduce((sum, size) => sum + size, 0) || 1;
  shell.slots.forEach((slot, index) => {
    const size = requiredItem(shell.sizes, index);
    if (pixel && policy.flexes(requiredItem(node.children, index))) {
      widgetKernel(slot).layout({ grow: 1, shrink: 1, basis: px(0) });
    } else if (pixel) {
      widgetKernel(slot).layout({
        grow: 0,
        shrink: 0,
        basis: px(size),
        ...(node.axis === "x" ? { width: px(size) } : { height: px(size) }),
      });
    } else {
      widgetKernel(slot).layout({ grow: (size / total) * 100, shrink: 1, basis: px(0) });
    }
  });
  shell.dividers.forEach((divider, index) => {
    const before = requiredItem(node.children, index);
    const after = requiredItem(node.children, index + 1);
    // A pixel split stores the flexing child as the sentinel weight 1 and
    // every other child in pixels. When the flexing child sits before this
    // divider, the separator's position is the following fixed child's size.
    const now =
      pixel && policy.flexes(before) && !policy.flexes(after)
        ? requiredItem(shell.sizes, index + 1)
        : requiredItem(shell.sizes, index);
    divider.value(Math.round(now), 0, undefined);
  });
}

/** Divider `index` sits between slots `index` and `index + 1`. A drag moves
 *  the live slots only; the owner hears about it once, on release. */
function buildDivider<L extends SplitLeaf>(
  shell: SplitShell<L>,
  index: number,
  options: SplitShellOptions<L>,
): SplitDivider {
  const { policy } = options;
  let startA = 0;
  let startB = 0;
  let startSizes: number[] = [];
  const extent = (slot: Box) => {
    const rect = slot.measure();
    return shell.node.axis === "x" ? rect.width : rect.height;
  };
  const begin = () => {
    startA = extent(requiredItem(shell.slots, index));
    startB = extent(requiredItem(shell.slots, index + 1));
    startSizes = [...shell.sizes];
  };
  const move = (delta: number) => {
    const node = shell.node;
    const a = requiredItem(node.children, index);
    const b = requiredItem(node.children, index + 1);
    const pair = startA + startB;
    if (pair <= 0) return;
    const minA = Math.min(options.minExtent(a, node.axis), pair / 2);
    const minB = Math.min(options.minExtent(b, node.axis), pair / 2);
    const nextA = Math.min(pair - minB, Math.max(minA, startA + delta));
    const nextB = pair - nextA;
    const sizes = [...startSizes];
    if (isPixelSplit(node, policy)) {
      if (!policy.flexes(a)) sizes[index] = Math.round(nextA);
      if (!policy.flexes(b)) sizes[index + 1] = Math.round(nextB);
    } else {
      const weight = requiredItem(startSizes, index) + requiredItem(startSizes, index + 1);
      sizes[index] = (weight * nextA) / pair;
      sizes[index + 1] = (weight * nextB) / pair;
    }
    shell.sizes = sizes;
    applySplitSizes(shell, policy);
  };
  return createSplitDivider({
    axis: shell.node.axis,
    color: accentColor(0.3),
    hoverColor: accentColor(0.6),
    label: options.label,
    onDragStart: begin,
    onDragMove: move,
    onDragCancel: () => {
      shell.sizes = [...startSizes];
      applySplitSizes(shell, policy);
    },
    onKey: (key, big) => {
      begin();
      const stride = big ? 80 : 8;
      const split = shell.node;
      const before = requiredItem(split.children, index);
      const after = requiredItem(split.children, index + 1);
      // valueNow is the fixed child after a leading flexing child, while a
      // positive delta grows the leading child. Flip the key so ArrowRight/End
      // raise the announced size and ArrowLeft/Home lower it.
      const reportsFollowing =
        isPixelSplit(split, policy) && policy.flexes(before) && !policy.flexes(after);
      const step =
        key === "lower" ? -stride : key === "upper" ? stride : key === "home" ? -1e6 : 1e6;
      move(reportsFollowing ? -step : step);
    },
    onCommit: () => {
      options.onCommit(shell);
    },
  });
}
