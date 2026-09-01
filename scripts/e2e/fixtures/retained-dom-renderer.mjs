export async function runRetainedDomContract() {
  const { RetainedNode, DomRetainedRenderer, retainedWidgets, reactive } =
    window.__retainedDomModules;
  const {
    Box,
    Button,
    Checkbox,
    Grid,
    Heading,
    Label,
    List,
    Progress,
    Select,
    SelectionModel,
    Separator,
    Slider,
    Stack,
  } = retainedWidgets;
  const { computed, signal } = reactive;
  const routedEvents = [];
  const controlEvents = [];
  const labeledPresses = [];
  let compoundPressBounds = null;
  const gestureEvents = [];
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
  const compoundButton = new Button()
    .w(140)
    .justify("start")
    .padX(12)
    .ariaLabel("Contract compound button")
    .tooltip("Contract tooltip")
    .child(new Label("Open compound"))
    .onClick((event) => {
      compoundPressBounds = event.bounds;
    });

  const tall = new RetainedNode("box").layout({ height: { unit: "px", value: 240 } });
  const scroller = new RetainedNode("scroll-view")
    .layout({ height: { unit: "px", value: 50 }, overflowY: "scroll" })
    .semantics({ label: "Contract scroller" })
    .append(tall);
  const grid = new Grid(3)
    .gap(5)
    .alignContent("start")
    .ariaLabel("Base grid")
    .children([new Label("one"), new Label("two"), new Label("three")]);
  const stack = new Stack()
    .h(30)
    .ariaLabel("Base stack")
    .child(new Box().ariaLabel("Stack overlay"));
  const heading = new Heading(2, "Base heading");
  const separator = new Separator();
  const checkbox = new Checkbox()
    .ariaLabel("Contract checkbox")
    .onChange((value) => controlEvents.push(`checked:${value}`));
  const labeledCheckbox = new Checkbox("Labeled choice").onClick(() =>
    labeledPresses.push("press"),
  );
  const slider = new Slider(25, 0, 100, 5)
    .ariaLabel("Contract slider")
    .onInput((value) => controlEvents.push(`slider:${value}`));
  const select = new Select([
    { value: "all", label: "All" },
    { value: "done", label: "Completed" },
  ])
    .ariaLabel("Contract select")
    .value("done")
    .onChange((value) => controlEvents.push(`select:${value}`));
  const progress = new Progress(0.4, 1).ariaLabel("Contract progress");
  const gesture = new Box()
    .h(24)
    .ariaLabel("Contract gesture")
    .translate(2, 3)
    .motion(["transform", "opacity"], 120, "ease-out")
    .onPointer((event) => gestureEvents.push(`pointer:${event.phase}`))
    .onWheel((event) => gestureEvents.push(`wheel:${event.deltaY}:${event.unit}`))
    .onDrag((event) => gestureEvents.push(`drag:${event.phase}:${event.deltaX}:${event.deltaY}`));
  const collectionItems = signal(
    Array.from({ length: 200 }, (_, index) => ({
      id: `item-${index}`,
      label: `Item ${index}`,
    })),
  );
  const collectionSelection = new SelectionModel("multiple");
  const collection = new List(collectionItems)
    .key((item) => item.id)
    .selection(collectionSelection)
    .row((item) => new Label().bindText(computed(() => item.get().label)))
    .h(80)
    .scrollY()
    .ariaLabel("Contract collection");
  const root = new RetainedNode("column")
    .layout({ gap: 4 })
    .append(left)
    .append(right)
    .append(list)
    .append(save)
    .append(compoundButton)
    .append(scroller)
    .append(grid)
    .append(stack)
    .append(heading)
    .append(separator)
    .append(checkbox)
    .append(labeledCheckbox)
    .append(slider)
    .append(select)
    .append(progress)
    .append(gesture)
    .append(collection);

  const mounted = root.mount(new DomRetainedRenderer(), host);
  const input = host.querySelector('input[aria-label="Retained field"]');
  const scrollElement = host.querySelector('[aria-label="Contract scroller"]');
  if (!(input instanceof HTMLInputElement) || !(scrollElement instanceof HTMLElement)) {
    throw new Error("initial semantic DOM was not realized");
  }

  field.focus(true);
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
  const compoundElement = host.querySelector('[aria-label="Contract compound button"]');
  const compoundChild = compoundElement?.firstElementChild;
  if (!(compoundElement instanceof HTMLElement) || !(compoundChild instanceof HTMLElement)) {
    throw new Error("retained compound button was not realized");
  }
  compoundChild.click();
  const compoundRect = compoundElement.getBoundingClientRect();
  const childRect = compoundChild.getBoundingClientRect();
  const compoundPress = {
    fired: compoundPressBounds !== null,
    matchesButton:
      compoundPressBounds !== null &&
      Math.abs(compoundPressBounds.left - compoundRect.left) < 0.01 &&
      Math.abs(compoundPressBounds.top - compoundRect.top) < 0.01 &&
      Math.abs(compoundPressBounds.right - compoundRect.right) < 0.01 &&
      Math.abs(compoundPressBounds.bottom - compoundRect.bottom) < 0.01,
    childInset: Math.round(childRect.left - compoundRect.left),
  };
  const eventState = {
    events: routedEvents.slice(),
    value: field.state.control.value,
    inputPrevented: inputEvent.defaultPrevented,
    keyPrevented: keyEvent.defaultPrevented,
    pressPrevented: pressEvent.defaultPrevented,
  };
  field.setTextSelection({ start: 2, end: 4, direction: "forward" });
  scroller.scrollTo(0, 31);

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
  const listElement = host.querySelector("ul");
  if (!listElement) throw new Error("retained list was not realized");
  const labelNodes = new Map([...listElement.children].map((node) => [node.textContent, node]));
  list.replaceChildren([third, first, second]);
  mounted.flush();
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

  const selection = field.textSelection();
  const measurement = field.measure();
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
    gridAlignContent: getComputedStyle(gridElement).alignContent,
    stackPosition: getComputedStyle(stackElement).position,
    overlayPosition: getComputedStyle(overlayElement).position,
    overlayInset: getComputedStyle(overlayElement).inset,
    headingLevel: headingElement.getAttribute("aria-level"),
    separatorRole: separatorElement.getAttribute("role"),
  };
  const checkboxElement = host.querySelector('[aria-label="Contract checkbox"]');
  const sliderElement = host.querySelector('[aria-label="Contract slider"]');
  const selectElement = host.querySelector('[role="button"][aria-label="Contract select"]');
  const progressElement = host.querySelector('[aria-label="Contract progress"]');
  if (
    !(checkboxElement instanceof HTMLInputElement) ||
    !(sliderElement instanceof HTMLInputElement) ||
    !(selectElement instanceof HTMLElement) ||
    !(progressElement instanceof HTMLProgressElement)
  ) {
    throw new Error("retained controls were not realized");
  }
  checkboxElement.checked = true;
  checkboxElement.dispatchEvent(new Event("change", { bubbles: true }));
  const labeledInput = [...host.querySelectorAll('input[type="checkbox"]')].find(
    (element) => element !== checkboxElement,
  );
  const labeledText = labeledInput?.nextElementSibling;
  if (!(labeledInput instanceof HTMLInputElement) || !(labeledText instanceof HTMLElement)) {
    throw new Error("retained labeled checkbox was not realized");
  }
  labeledText.click();
  sliderElement.value = "40";
  sliderElement.dispatchEvent(new InputEvent("input", { bubbles: true }));
  const nativeSelect = selectElement.querySelector("select");
  selectElement.click();
  let selectMenu = null;
  for (let attempt = 0; attempt < 100 && !selectMenu; attempt++) {
    const candidate = [...document.querySelectorAll(".yore-context-menu")].find((element) =>
      element.shadowRoot?.textContent?.includes("Completed"),
    );
    if (candidate && getComputedStyle(candidate).visibility === "visible") {
      selectMenu = candidate;
    }
    if (!selectMenu) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const popupOpened =
    selectElement.getAttribute("aria-expanded") === "true" && selectMenu instanceof HTMLElement;
  const allLabel = [...(selectMenu?.shadowRoot?.querySelectorAll("span") ?? [])].find(
    (element) => element.textContent === "All",
  );
  const allRow = allLabel?.parentElement;
  if (!(allRow instanceof HTMLElement)) throw new Error("retained select popup was not realized");
  const rowBounds = allRow.getBoundingClientRect();
  allRow.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerId: 12,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: rowBounds.left + 4,
      clientY: rowBounds.top + 4,
    }),
  );
  allRow.dispatchEvent(
    new PointerEvent("pointerup", {
      bubbles: true,
      cancelable: true,
      pointerId: 12,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: 0,
      clientX: rowBounds.left + 4,
      clientY: rowBounds.top + 4,
    }),
  );
  for (let attempt = 0; attempt < 100 && document.contains(selectMenu); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const controls = {
    events: controlEvents,
    checked: checkbox.state.control.checked,
    sliderValue: slider.state.control.value,
    selectValue: select.getValue(),
    selectedLabel: selectElement.textContent,
    nativeSelect: nativeSelect !== null,
    popupOpened,
    popupClosed: !document.contains(selectMenu),
    progressValue: progressElement.value,
    progressMax: progressElement.max,
    labeledText: labeledText.textContent,
    labeledPresses: labeledPresses.length,
  };
  const gestureElement = host.querySelector('[aria-label="Contract gesture"]');
  if (!(gestureElement instanceof HTMLElement)) throw new Error("gesture target was not realized");
  const pointerInit = {
    bubbles: true,
    cancelable: true,
    pointerId: 9,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    buttons: 1,
  };
  gestureElement.dispatchEvent(
    new PointerEvent("pointerdown", { ...pointerInit, clientX: 10, clientY: 20 }),
  );
  gestureElement.dispatchEvent(
    new PointerEvent("pointermove", { ...pointerInit, clientX: 17, clientY: 29 }),
  );
  gestureElement.dispatchEvent(
    new PointerEvent("pointerup", { ...pointerInit, buttons: 0, clientX: 20, clientY: 31 }),
  );
  gestureElement.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 8, deltaMode: 0 }));
  const gestureStyle = getComputedStyle(gestureElement);
  const gestures = {
    events: gestureEvents,
    transform: gestureStyle.transform,
    transition: gestureStyle.transition,
  };
  const collectionElement = host.querySelector('[aria-label="Contract collection"]');
  if (!(collectionElement instanceof HTMLElement))
    throw new Error("retained collection was not realized");
  const initialRows = [...collectionElement.children];
  collectionElement.scrollTop = 48;
  const nextItems = [...collectionItems.get()]
    .reverse()
    .map((item) => (item.id === "item-0" ? { ...item, label: "Item 0 updated" } : { ...item }));
  collectionItems.set(nextItems);
  collection.flush();
  const reorderedRows = [...collectionElement.children];
  const scrollPreserved = collectionElement.scrollTop === 48;
  const identities = reorderedRows.every(
    (row, index) => row === initialRows[initialRows.length - 1 - index],
  );
  const updatedLabel = reorderedRows.at(-1)?.textContent;
  reorderedRows[0].dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
  );
  reorderedRows[2].dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }),
  );
  collection.flush();
  const clickSelection = [...collectionSelection.values()];
  const ariaSelected = reorderedRows.filter(
    (row) => row.getAttribute("aria-selected") === "true",
  ).length;
  collectionSelection.clear();
  collectionElement.focus();
  // The fixture is body-mounted, so Ctrl makes the desktop icon broker yield
  // while preserving the List's one-step ArrowDown behavior.
  collectionElement.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowDown",
      code: "ArrowDown",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await Promise.resolve();
  collection.flush();
  const collectionState = {
    count: reorderedRows.length,
    identities,
    updatedLabel,
    scrollPreserved,
    clickSelection,
    ariaSelected,
    keyboardSelection: [...collectionSelection.values()],
    focused: document.activeElement === collectionElement,
  };
  compoundElement.dispatchEvent(new PointerEvent("pointerenter"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const tooltipElement = document.querySelector(".yore-tooltip");
  const tooltipState = {
    title: compoundElement.title,
    text: tooltipElement?.textContent ?? null,
    open: tooltipElement?.classList.contains("open") ?? false,
    wired: compoundElement.__cbTooltipWired === true,
  };
  compoundElement.dispatchEvent(new PointerEvent("pointerleave"));
  mounted.dispose();

  return {
    movedState,
    reorderState,
    afterPatch,
    afterReinsert,
    eventState,
    compoundPress,
    selection,
    measured: measurement.width > 0,
    basePrimitives,
    controls,
    gestures,
    collection: collectionState,
    tooltip: tooltipState,
    unmounted: host.childElementCount === 0,
  };
}

export function mountRetainedTreeContract() {
  const { DomRetainedRenderer, retainedWidgets } = window.__retainedDomModules;
  const { Tree } = retainedWidgets;
  const host = document.createElement("div");
  host.id = "retained-tree-contract-host";
  host.style.cssText = [
    "position:fixed",
    "right:24px",
    "top:24px",
    "width:320px",
    "height:280px",
    "box-sizing:border-box",
    "padding:8px",
    "border:1px solid rgb(var(--c-accent) / .4)",
    "background:var(--bg-window)",
    "z-index:200001",
  ].join(";");
  document.body.append(host);

  const state = { selections: [], toggles: [], contexts: [], keys: [], moves: [] };
  const tree = new Tree()
    .wFull()
    .h(262)
    .nodes([
      {
        id: "projects",
        label: "Projects",
        icon: "folder",
        count: 2,
        children: [
          { id: "alpha", label: "Alpha.txt", icon: "file" },
          { id: "archive", label: "Archive", icon: "folder", children: [] },
        ],
      },
      { id: "shared", label: "Shared", icon: "folder", children: [] },
    ])
    .expanded(["projects"])
    .dnd()
    .onSelect((id, kind) => state.selections.push(`${id}:${kind}`))
    .onToggle((id, expanded) => state.toggles.push(`${id}:${expanded}`))
    .onContext((detail) => state.contexts.push(`${detail.kind}:${detail.id}`))
    .onKeys((key, preventDefault) => {
      state.keys.push(key);
      if (key === "Delete") preventDefault();
    })
    .onMove((source, target) => state.moves.push(`${source}->${target ?? "root"}`));
  const mounted = tree.mount(new DomRetainedRenderer(), host);
  const alpha = host.querySelector('[role="treeitem"][aria-label="Alpha.txt"]');
  if (!(alpha instanceof HTMLElement)) throw new Error("retained Tree rows were not realized");

  window.__retainedTreeState = state;
  window.__retainedTreeAlpha = alpha;
  window.__retainedTreeIdentity = () =>
    host.querySelector('[role="treeitem"][aria-label="Alpha.txt"]') === alpha;
  window.__retainedTreeDispose = () => {
    mounted.dispose();
    host.remove();
  };

  return {
    labels: [...host.querySelectorAll('[role="treeitem"]')].map((row) => row.ariaLabel),
    rowHeight: alpha.getBoundingClientRect().height,
    alphaPaddingLeft: getComputedStyle(alpha).paddingLeft,
    scrollbar: getComputedStyle(host.querySelector('[role="tree"]')).scrollbarWidth,
  };
}

export function mountRetainedSplitViewContract(seedStorage = true) {
  const { DomRetainedRenderer, retainedWidgets, reactive } = window.__retainedDomModules;
  const { Box, Label, SplitView } = retainedWidgets;
  const { signal } = reactive;
  const pixelKey = "yore-splitter.retained-split-contract";
  const ratioKey = "retained-split-ratio-contract";
  if (seedStorage) {
    localStorage.setItem(pixelKey, "160");
    localStorage.setItem(ratioKey, "0.4000");
  }

  const host = document.createElement("div");
  host.id = "retained-split-contract-host";
  host.style.cssText = [
    "position:fixed",
    "left:24px",
    "top:24px",
    "width:640px",
    "height:430px",
    "box-sizing:border-box",
    "padding:10px",
    "border:1px solid rgb(var(--c-accent) / .4)",
    "background:var(--bg-window)",
    "z-index:200002",
  ].join(";");
  document.body.append(host);

  const showPixelB = signal(true);
  const pixelA = new Box()
    .ariaLabel("Split pixel pane A")
    .bg(retainedWidgets.accent(0.08))
    .child(new Label("Pixel pane A").p(8));
  const pixelB = new Box()
    .grow()
    .ariaLabel("Split pixel pane B")
    .bg(retainedWidgets.accent(0.03))
    .child(new Label("Pixel pane B").p(8));
  const pixelSplit = new SplitView(pixelA, pixelB, {
    persistKey: "retained-split-contract",
    defaultPx: 120,
    min: 96,
    max: 260,
  })
    .wFull()
    .h(190)
    .bindShowB(showPixelB);

  const ratioA = new Box()
    .grow()
    .ariaLabel("Split ratio pane A")
    .bg(retainedWidgets.accent(0.08))
    .child(new Label("Ratio pane A").p(8));
  const ratioB = new Box()
    .grow()
    .ariaLabel("Split ratio pane B")
    .bg(retainedWidgets.accent(0.03))
    .child(new Label("Ratio pane B").p(8));
  const ratioSplit = new SplitView(ratioA, ratioB, {
    mode: "ratio",
    axis: "y",
    persistKey: ratioKey,
    defaultRatio: 0.3,
    min: 0.2,
    max: 0.8,
  })
    .wFull()
    .h(190);

  const root = new Box().flexCol().gap(12).fill().children([pixelSplit, ratioSplit]);
  const mounted = root.mount(new DomRetainedRenderer(), host);
  const pixelElement = host.querySelector('[aria-label="Split pixel pane A"]');
  const ratioElement = host.querySelector('[aria-label="Split ratio pane A"]');
  if (!(pixelElement instanceof HTMLElement) || !(ratioElement instanceof HTMLElement)) {
    throw new Error("retained SplitView panes were not realized");
  }

  const state = () => {
    const separators = host.querySelectorAll('[role="separator"]');
    const pixelDivider = separators[0];
    const ratioDivider = separators[1];
    const pixelLine = pixelDivider?.firstElementChild;
    const ratioLine = ratioDivider?.firstElementChild;
    return {
      pixelWidth: pixelElement.getBoundingClientRect().width,
      ratioHeight: ratioElement.getBoundingClientRect().height,
      pixelHitWidth: pixelDivider?.getBoundingClientRect().width,
      ratioHitHeight: ratioDivider?.getBoundingClientRect().height,
      pixelLineWidth: pixelLine?.getBoundingClientRect().width,
      ratioLineHeight: ratioLine?.getBoundingClientRect().height,
      pixelOrientation: pixelDivider?.getAttribute("aria-orientation"),
      ratioOrientation: ratioDivider?.getAttribute("aria-orientation"),
      pixelValue: pixelDivider?.getAttribute("aria-valuenow"),
      ratioValue: ratioDivider?.getAttribute("aria-valuenow"),
      pixelStorage: localStorage.getItem(pixelKey),
      ratioStorage: localStorage.getItem(ratioKey),
      pixelBDisplay: getComputedStyle(host.querySelector('[aria-label="Split pixel pane B"]'))
        .display,
      pixelDividerDisplay: getComputedStyle(pixelDivider).display,
    };
  };

  window.__retainedSplitShowPixelB = showPixelB;
  window.__retainedSplitState = state;
  window.__retainedSplitIdentity = () =>
    host.querySelector('[aria-label="Split pixel pane A"]') === pixelElement &&
    host.querySelector('[aria-label="Split ratio pane A"]') === ratioElement;
  window.__retainedSplitDispose = () => {
    mounted.dispose();
    host.remove();
  };
  return state();
}

export function mountRetainedRailFilterContract() {
  const { DomRetainedRenderer, retainedWidgets, reactive } = window.__retainedDomModules;
  const { Box, Label, SearchField, Sidebar } = retainedWidgets;
  const { signal } = reactive;
  const current = signal("all");
  const query = signal("");
  const state = { changes: [], contexts: [] };
  const host = document.createElement("div");
  host.id = "retained-rail-filter-contract-host";
  host.style.cssText = [
    "position:fixed",
    "left:24px",
    "top:24px",
    "width:520px",
    "height:260px",
    "box-sizing:border-box",
    "padding:10px",
    "border:1px solid rgb(var(--c-accent) / .4)",
    "background:var(--bg-window)",
    "z-index:200002",
  ].join(";");
  document.body.append(host);

  const sidebar = new Sidebar(
    [
      {
        header: "Categories",
        items: [
          { id: "all", label: "All Programs", count: 12 },
          {
            id: "games",
            label: "Games",
            trailing: new Label("new").opacity(0.6),
            onContext: (event) => state.contexts.push(`${event.clientX}:${event.clientY}`),
          },
          { id: "empty", label: "No programs", disabled: true },
        ],
      },
    ],
    current,
    { onChange: (value) => state.changes.push(value) },
  )
    .w(180)
    .h(238);
  const search = new SearchField(query, { placeholder: "Search programs" }).w(290);
  const content = new Box()
    .grow()
    .p(12)
    .child(search)
    .child(new Label("Filter contract").mT(16).opacity(0.6));
  const root = new Box().flexRow().items("stretch").fill().gap(12).children([sidebar, content]);
  const mounted = root.mount(new DomRetainedRenderer(), host);
  const navigation = host.querySelector('[role="navigation"]');
  const games = navigation?.querySelectorAll('[role="button"]')[1];
  const input = host.querySelector('[aria-label="Search programs"]');
  if (
    !(navigation instanceof HTMLElement) ||
    !(games instanceof HTMLElement) ||
    !(input instanceof HTMLInputElement)
  ) {
    throw new Error("retained rail/filter controls were not realized");
  }

  const read = () => {
    const rows = [...navigation.querySelectorAll('[role="button"]')];
    const clear = host.querySelector('[aria-label="Clear"]');
    return {
      navRole: navigation.getAttribute("role"),
      rowLabels: rows.map((row) => row.textContent.trim()),
      selected: rows
        .find((row) => row.getAttribute("aria-selected") === "true")
        ?.textContent.trim(),
      disabled: rows.at(-1)?.getAttribute("aria-disabled"),
      disabledTabIndex: rows.at(-1)?.getAttribute("tabindex"),
      query: query.get(),
      inputValue: input.value,
      clearDisplay: clear ? getComputedStyle(clear).display : null,
      inputFocused: document.activeElement === input,
      changes: [...state.changes],
      contexts: [...state.contexts],
      headerTransform: getComputedStyle(navigation.firstElementChild?.firstElementChild)
        .textTransform,
    };
  };
  window.__retainedRailQuery = query;
  window.__retainedRailState = read;
  window.__retainedRailGames = games;
  window.__retainedRailInput = input;
  window.__retainedRailIdentity = () =>
    navigation.querySelectorAll('[role="button"]')[1] === games &&
    host.querySelector('[aria-label="Search programs"]') === input;
  window.__retainedRailDispose = () => {
    mounted.dispose();
    host.remove();
  };
  return read();
}

export function mountRetainedReorderContract() {
  const { DomRetainedRenderer, retainedWidgets } = window.__retainedDomModules;
  const { Box, Button, Label } = retainedWidgets;
  const host = document.createElement("div");
  host.id = "retained-reorder-contract-host";
  host.style.cssText = [
    "position:fixed",
    "left:24px",
    "bottom:24px",
    "width:410px",
    "box-sizing:border-box",
    "padding:10px",
    "border:1px solid rgb(var(--c-accent) / .4)",
    "background:var(--bg-window)",
    "z-index:200001",
  ].join(";");
  document.body.append(host);

  const state = { reorders: [], protectedPresses: 0, drags: [] };
  const items = new Map();
  const makeItem = (id, label) => {
    const item = new Box()
      .flexRow()
      .w(120)
      .h(32)
      .padX(6)
      .gap(4)
      .border(retainedWidgets.accent(0.3))
      .bg(retainedWidgets.accent(0.08))
      .ariaLabel(`Reorder ${label}`)
      .reorderItem(id)
      .onDrag((event) => state.drags.push(`${id}:${event.phase}:${event.deltaX}`))
      .child(new Label(label).grow());
    if (id === "alpha") {
      item.child(
        new Button()
          .text("×")
          .w(22)
          .h(22)
          .ariaLabel("Protected Alpha action")
          .noDrag()
          .onClick(() => void state.protectedPresses++),
      );
    }
    items.set(id, item);
    return item;
  };
  const order = ["alpha", "beta", "gamma"];
  const strip = new Box()
    .flexRow()
    .gap(6)
    .ariaLabel("Retained reorder strip")
    .reorderable({
      onReorder(source, target, after) {
        state.reorders.push(`${source}:${target}:${after}`);
        const from = order.indexOf(source);
        if (from < 0) return;
        order.splice(from, 1);
        let to = order.indexOf(target);
        if (to < 0) return;
        if (after) to += 1;
        order.splice(to, 0, source);
        strip.replaceChildren(order.map((id) => items.get(id)));
      },
    })
    .children([makeItem("alpha", "Alpha"), makeItem("beta", "Beta"), makeItem("gamma", "Gamma")]);
  const mounted = strip.mount(new DomRetainedRenderer(), host);
  const alpha = host.querySelector('[aria-label="Reorder Alpha"]');
  if (!(alpha instanceof HTMLElement)) throw new Error("retained reorder items were not realized");

  window.__retainedReorderState = state;
  window.__retainedReorderAlpha = alpha;
  window.__retainedReorderIdentity = () =>
    host.querySelector('[aria-label="Reorder Alpha"]') === alpha;
  window.__retainedReorderDispose = () => {
    mounted.dispose();
    host.remove();
  };
  return {
    labels: [...host.querySelectorAll('[aria-label^="Reorder "]')].map((item) =>
      item.getAttribute("aria-label"),
    ),
  };
}

export function mountRetainedIconGridContract() {
  const { DomRetainedRenderer, retainedWidgets, keyboard } = window.__retainedDomModules;
  const { Box, IconGrid, Label } = retainedWidgets;
  const host = document.createElement("div");
  host.id = "retained-icon-grid-contract-host";
  host.style.cssText = [
    "position:fixed",
    "left:24px",
    "bottom:24px",
    "width:390px",
    "height:240px",
    "box-sizing:border-box",
    "border:1px solid rgb(var(--c-accent) / .4)",
    "background:var(--bg-window)",
    "z-index:200001",
  ].join(";");
  document.body.append(host);

  const state = { selections: [], opens: [], contexts: [], emptyContexts: [], keys: [] };
  const tileContent = (glyph, label) =>
    new Box()
      .flexCol()
      .items("center")
      .gap(5)
      .child(new Label(glyph).size(28).lineHeight(1))
      .child(new Label(label).size(14));
  const grid = new IconGrid()
    .fill()
    .tile(tileContent("▣", "Documents"), {
      id: "documents",
      selected: true,
      onOpen: () => state.opens.push("documents"),
      onContext: ({ x, y }) => state.contexts.push(`documents:${Math.round(x)}:${Math.round(y)}`),
    })
    .tile(tileContent("♫", "Music"), {
      id: "music",
      onOpen: () => state.opens.push("music"),
      onContext: ({ x, y }) => state.contexts.push(`music:${Math.round(x)}:${Math.round(y)}`),
    })
    .tile(tileContent("▧", "Pictures"), {
      id: "pictures",
      onOpen: () => state.opens.push("pictures"),
      onContext: ({ x, y }) => state.contexts.push(`pictures:${Math.round(x)}:${Math.round(y)}`),
    })
    .tile(tileContent("◇", "Read only"), { id: "readonly", selectable: false })
    .onSelectionChange((ids) => state.selections.push([...ids].sort().join(",")))
    .onEmptyContextMenu(({ x, y }) =>
      state.emptyContexts.push(`${Math.round(x)}:${Math.round(y)}`),
    );
  const offKeys = keyboard.pushHandler("retained-icon-grid-contract", (event) => {
    const handled = grid.handleKey({
      key: event.key,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
    state.keys.push(`${event.key}:${handled}`);
    return handled;
  });
  grid.own(offKeys);
  const mounted = grid.mount(new DomRetainedRenderer(), host);
  const musicTile = [...host.querySelectorAll('[role="gridcell"]')].find((tile) =>
    tile.textContent.includes("Music"),
  );
  if (!(musicTile instanceof HTMLElement)) throw new Error("retained icon tiles were not realized");

  window.__retainedIconGridState = state;
  window.__retainedIconGrid = grid;
  window.__retainedIconGridMusic = musicTile;
  window.__retainedIconGridIdentity = () =>
    [...host.querySelectorAll('[role="gridcell"]')].find((tile) =>
      tile.textContent.includes("Music"),
    ) === musicTile;
  window.__retainedIconGridDispose = () => {
    mounted.dispose();
    host.remove();
  };
  return {
    labels: [...host.querySelectorAll('[role="gridcell"]')].map((tile) => tile.textContent.trim()),
    columnTemplate: getComputedStyle(host.querySelector('[role="grid"]')).gridTemplateColumns,
    selected: [...grid.selectedIds()],
  };
}

export function mountRetainedVirtualListContract() {
  const { DomRetainedRenderer, retainedWidgets, reactive } = window.__retainedDomModules;
  const { Box, Label, VirtualList } = retainedWidgets;
  const { computed, onCleanup, signal } = reactive;
  const host = document.createElement("div");
  host.id = "retained-virtual-list-contract-host";
  host.style.cssText = [
    "position:fixed",
    "left:24px",
    "bottom:24px",
    "width:360px",
    "height:220px",
    "box-sizing:border-box",
    "border:1px solid rgb(var(--c-accent) / .4)",
    "background:var(--bg-window)",
    "z-index:200001",
  ].join(";");
  document.body.append(host);

  const items = signal(
    Array.from({ length: 1000 }, (_, index) => ({
      id: `row-${index}`,
      label: `Library row ${index}`,
    })),
  );
  const state = { renders: 0, disposals: 0, presses: [] };
  const list = new VirtualList(
    items,
    { estimateSize: 24, overscan: 2, key: (item) => item.id },
    (item, index) => {
      state.renders++;
      onCleanup(() => state.disposals++);
      return new Box()
        .flexRow()
        .items("center")
        .h(24)
        .padX(8)
        .borderBottom(retainedWidgets.accent(0.12))
        .hover((style) => style.bg(retainedWidgets.accent(0.08)))
        .onClick(() => state.presses.push(item.get().id))
        .child(
          new Label()
            .tabularNums()
            .bindText(computed(() => `${index.get() + 1}. ${item.get().label}`)),
        );
    },
  ).fill();
  const mounted = list.mount(new DomRetainedRenderer(), host);

  window.__retainedVirtualList = list;
  window.__retainedVirtualItems = items;
  window.__retainedVirtualState = state;
  window.__retainedVirtualCapture = (label) => {
    window.__retainedVirtualCaptured = [...host.querySelectorAll('[role="listitem"]')].find((row) =>
      row.textContent.includes(label),
    );
  };
  window.__retainedVirtualIdentity = (label) =>
    [...host.querySelectorAll('[role="listitem"]')].find((row) =>
      row.textContent.includes(label),
    ) === window.__retainedVirtualCaptured;
  window.__retainedVirtualDispose = () => {
    mounted.dispose();
    host.remove();
  };
  return {
    range: list.visibleRange(),
    rendered: host.querySelectorAll('[role="listitem"]').length,
    spacerHeight: host.querySelector('[role="list"] > div').getBoundingClientRect().height,
  };
}
