import { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { DomWidgetRenderer } from "../../sdk/platform/renderer/dom/dom-renderer.ts";
import type { WidgetHostInputSink } from "../../sdk/platform/renderer/types.ts";

/** Browser regression for #1907. Run after boot through agent-browser eval. */
export function checkRetainedAttachmentOrder(): string {
  const host = document.createElement("div");
  document.body.append(host);
  const renderer = new DomWidgetRenderer();
  const root = new WidgetNode("box");
  const child = new WidgetNode("box");
  const grandchild = new WidgetNode("text");
  child.append(grandchild).layout({ gap: 8 });
  const tree = renderer.mount(
    root.snapshot(),
    host,
    () => ({ type: "ignored" }),
    {} as WidgetHostInputSink,
  );
  try {
    // A patch can target a widget before a later children snapshot in the
    // same batch realizes it. That later snapshot already has its full state.
    renderer.apply(tree, [
      { type: "layout", id: child.id, changes: { gap: 4 } },
      { type: "children", id: child.id, children: [grandchild.snapshot()] },
      { type: "children", id: root.id, children: [child.snapshot()] },
    ]);
    if (
      tree.attachments.get(child.id)?.layoutState.gap !== 8 ||
      !tree.attachments.has(grandchild.id)
    )
      throw new Error("the later snapshot did not realize the complete subtree state");

    // A removed parent also retires its descendants. A queued update for one
    // of them has no target until another snapshot explicitly reattaches it.
    renderer.apply(tree, [
      { type: "children", id: root.id, children: [] },
      { type: "layout", id: grandchild.id, changes: { gap: 2 } },
    ]);
    if (tree.attachments.has(child.id) || tree.attachments.has(grandchild.id))
      throw new Error("removed descendants remained attached");
    renderer.apply(tree, [{ type: "children", id: root.id, children: [child.snapshot()] }]);
    if (
      tree.attachments.get(child.id)?.layoutState.gap !== 8 ||
      !tree.attachments.has(grandchild.id)
    )
      throw new Error("the reattached snapshot lost subtree state");
    return "early and stale retained attachment patches survived";
  } finally {
    renderer.unmount(tree);
    host.remove();
  }
}
