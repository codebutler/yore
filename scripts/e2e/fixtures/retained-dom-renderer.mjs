export function runRetainedDomContract() {
  const { RetainedNode, DomRetainedRenderer } = window.__retainedDomModules;
  const host = document.createElement("div");
  host.id = "retained-dom-contract-host";
  host.style.cssText = "position:fixed;left:20px;top:20px;width:500px;height:400px;z-index:200000";
  document.body.append(host);

  const field = new RetainedNode("text-field")
    .control({ value: "abcdef" })
    .semantics({ label: "Retained field" });
  const left = new RetainedNode("column").append(field);
  const right = new RetainedNode("column");

  const first = new RetainedNode("label").content({ text: "first" });
  const second = new RetainedNode("label").content({ text: "second" });
  const third = new RetainedNode("label").content({ text: "third" });
  const list = new RetainedNode("list").append(first).append(second).append(third);

  const tall = new RetainedNode("box").layout({ height: { unit: "px", value: 240 } });
  const scroller = new RetainedNode("scroll-view")
    .layout({ height: { unit: "px", value: 50 }, overflowY: "scroll" })
    .append(tall);
  const root = new RetainedNode("column")
    .layout({ gap: 4 })
    .append(left)
    .append(right)
    .append(list)
    .append(scroller);

  const mounted = root.mount(new DomRetainedRenderer(), host);
  const input = host.querySelector('input[aria-label="Retained field"]');
  const scrollElement = host.firstElementChild?.lastElementChild;
  if (!(input instanceof HTMLInputElement) || !(scrollElement instanceof HTMLElement)) {
    throw new Error("initial semantic DOM was not realized");
  }

  mounted.command({ type: "focus", id: field.id, preventScroll: true });
  mounted.command({
    type: "set-text-selection",
    id: field.id,
    selection: { start: 2, end: 4, direction: "forward" },
  });
  scrollElement.scrollTop = 31;

  // Both parent order patches flush together. The renderer must move the same
  // browser node without an intermediate detach.
  right.append(field);
  mounted.flush();
  const movedInput = host.querySelector('input[aria-label="Retained field"]');
  const movedState = {
    sameNode: movedInput === input,
    focused: document.activeElement === input,
    start: input.selectionStart,
    end: input.selectionEnd,
  };

  // Reordering uses native state-preserving moves and does not recreate any
  // keyed child attachment.
  const labelNodes = new Map(
    [...host.querySelectorAll("li, span")].map((node) => [node.textContent, node]),
  );
  list.replaceChildren([third, first, second]);
  mounted.flush();
  const listElement = host.querySelector("ul");
  if (!listElement) throw new Error("retained list was not realized");
  const reordered = [...listElement.children];
  const reorderState = {
    order: reordered.map((node) => node.textContent),
    identities: reordered.every((node) => labelNodes.get(node.textContent) === node),
  };

  // Unrelated state and same-value controlled patches preserve native
  // selection and scroll. A detach/reinsert preserves attachment identity.
  field.control({ value: "abcdef" }).paint({ opacity: 0.9 });
  scroller.paint({ radius: 3 });
  mounted.flush();
  const afterPatch = {
    focused: document.activeElement === input,
    start: input.selectionStart,
    end: input.selectionEnd,
    scrollTop: scrollElement.scrollTop,
  };

  root.remove(scroller);
  mounted.flush();
  root.append(scroller);
  mounted.flush();
  const reinsertedScroller = host.firstElementChild?.lastElementChild;
  const afterReinsert = {
    sameNode: reinsertedScroller === scrollElement,
  };

  const selection = mounted.command({ type: "read-text-selection", id: field.id });
  const measurement = mounted.command({ type: "measure", id: field.id });
  mounted.dispose();

  return {
    movedState,
    reorderState,
    afterPatch,
    afterReinsert,
    selection,
    measured: measurement.type === "rect" && measurement.rect.width > 0,
    unmounted: host.childElementCount === 0,
  };
}
