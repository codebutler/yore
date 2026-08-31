export function runRetainedDomContract() {
  const { RetainedNode, DomRetainedRenderer, retainedWidgets } = window.__retainedDomModules;
  const { Box, Grid, Heading, Label, Separator, Stack } = retainedWidgets;
  const routedEvents = [];
  const host = document.createElement("div");
  host.id = "retained-dom-contract-host";
  host.style.cssText = "position:fixed;left:20px;top:20px;width:500px;height:400px;z-index:200000";
  document.body.append(host);

  const field = new RetainedNode("text-field")
    .control({ value: "abcdef" })
    .semantics({ label: "Retained field" })
    .onInputEvent((event) => {
      routedEvents.push(`input:${event.value}`);
      return { type: "prevent-default" };
    })
    .onKeyEvent((event) => {
      routedEvents.push(`key:${event.kind}:${event.key}`);
      return event.key === "Enter" ? { type: "consume" } : undefined;
    })
    .onFocusEvent((event) => routedEvents.push(`focus:${event.focused}`));
  const left = new RetainedNode("column").append(field);
  const right = new RetainedNode("column");

  const first = new RetainedNode("label").content({ text: "first" });
  const second = new RetainedNode("label").content({ text: "second" });
  const third = new RetainedNode("label").content({ text: "third" });
  const list = new RetainedNode("list").append(first).append(second).append(third);
  const save = new RetainedNode("button").content({ text: "Save" }).onPress(() => {
    routedEvents.push("press:save");
    return { type: "consume" };
  });

  const tall = new RetainedNode("box").layout({ height: { unit: "px", value: 240 } });
  const scroller = new RetainedNode("scroll-view")
    .layout({ height: { unit: "px", value: 50 }, overflowY: "scroll" })
    .semantics({ label: "Contract scroller" })
    .append(tall);
  const grid = new Grid(3)
    .gap(5)
    .ariaLabel("Base grid")
    .children([new Label("one"), new Label("two"), new Label("three")]);
  const stack = new Stack()
    .h(30)
    .ariaLabel("Base stack")
    .child(new Box().ariaLabel("Stack overlay"));
  const heading = new Heading(2, "Base heading");
  const separator = new Separator();
  const root = new RetainedNode("column")
    .layout({ gap: 4 })
    .append(left)
    .append(right)
    .append(list)
    .append(save)
    .append(scroller)
    .append(grid)
    .append(stack)
    .append(heading)
    .append(separator);

  const mounted = root.mount(new DomRetainedRenderer(), host);
  const input = host.querySelector('input[aria-label="Retained field"]');
  const scrollElement = host.querySelector('[aria-label="Contract scroller"]');
  if (!(input instanceof HTMLInputElement) || !(scrollElement instanceof HTMLElement)) {
    throw new Error("initial semantic DOM was not realized");
  }

  mounted.command({ type: "focus", id: field.id, preventScroll: true });
  input.value = "typed";
  const inputEvent = new InputEvent("input", { bubbles: true, cancelable: true });
  input.dispatchEvent(inputEvent);
  const keyEvent = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(keyEvent);
  const saveElement = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "Save",
  );
  if (!saveElement) throw new Error("retained button was not realized");
  const pressEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
  saveElement.dispatchEvent(pressEvent);
  const eventState = {
    events: routedEvents.slice(),
    value: field.state.control.value,
    inputPrevented: inputEvent.defaultPrevented,
    keyPrevented: keyEvent.defaultPrevented,
    pressPrevented: pressEvent.defaultPrevented,
  };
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
  field.control({ value: "typed" }).paint({ opacity: 0.9 });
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
  const reinsertedScroller = host.querySelector('[aria-label="Contract scroller"]');
  const afterReinsert = {
    sameNode: reinsertedScroller === scrollElement,
  };

  const selection = mounted.command({ type: "read-text-selection", id: field.id });
  const measurement = mounted.command({ type: "measure", id: field.id });
  const gridElement = host.querySelector('[aria-label="Base grid"]');
  const stackElement = host.querySelector('[aria-label="Base stack"]');
  const overlayElement = host.querySelector('[aria-label="Stack overlay"]');
  const headingElement = host.querySelector('[role="heading"]');
  const separatorElement = host.querySelector('[role="separator"]');
  if (
    !(gridElement instanceof HTMLElement) ||
    !(stackElement instanceof HTMLElement) ||
    !(overlayElement instanceof HTMLElement) ||
    !(headingElement instanceof HTMLElement) ||
    !(separatorElement instanceof HTMLElement)
  ) {
    throw new Error("retained base primitives were not realized");
  }
  const basePrimitives = {
    gridDisplay: getComputedStyle(gridElement).display,
    gridColumnCount: getComputedStyle(gridElement).gridTemplateColumns.split(" ").length,
    stackPosition: getComputedStyle(stackElement).position,
    overlayPosition: getComputedStyle(overlayElement).position,
    overlayInset: getComputedStyle(overlayElement).inset,
    headingLevel: headingElement.getAttribute("aria-level"),
    separatorRole: separatorElement.getAttribute("role"),
  };
  mounted.dispose();

  return {
    movedState,
    reorderState,
    afterPatch,
    afterReinsert,
    eventState,
    selection,
    measured: measurement.type === "rect" && measurement.rect.width > 0,
    basePrimitives,
    unmounted: host.childElementCount === 0,
  };
}
