import { ListView } from "../../../sdk/gui/internal/widgets/list-view.ts";
import { Separator } from "../../../sdk/gui/internal/widgets/separator.ts";
import { Stack } from "../../../sdk/gui/internal/widgets/stack.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";
import { DomWindowFrameAttachment } from "../../../sdk/platform/renderer/dom/window-frame-renderer.ts";
import { DomWidgetRenderer } from "../../../sdk/platform/renderer/dom/dom-renderer.ts";
import { Window, windowSystem } from "../../../sdk/gui/internal/widgets/window.ts";
import { required } from "../../../sdk/std/testing/required.ts";
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { Input } from "../../../sdk/gui/internal/widgets/input.ts";
import { windowFrameNode } from "../../../sdk/gui/internal/window-frame/frame-node.ts";
import { widgetKernel } from "../../../sdk/gui/internal/widget-kernel-access.ts";

function retainedModules() {
  const modules = window.__retainedDomModules;
  if (!modules) throw new Error("Retained contract modules have not been installed");
  return modules;
}

export async function runDomWindowCommitFocusOrderContract() {
  const frame = document.createElement("section");
  const body = document.createElement("div");
  body.className = "yore-window-body";
  const input = document.createElement("input");
  body.append(input);
  frame.append(body);
  document.body.append(frame);
  const attachment = new DomWindowFrameAttachment(
    frame,
    { name: "Commit focus order", width: 200, height: 100 },
    () => {},
  );
  attachment.bindChildren(new Map([["window-body", body]]), [body]);
  /** @param {boolean} visible */
  const state = (visible) => ({
    visible,
    minimized: false,
    active: true,
    closed: false,
    collapsed: false,
    maximized: false,
    taskButtonHidden: false,
    attention: false,
    offDesktop: false,
    pinned: false,
    unsaved: false,
  });
  const initial = attachment.prepareProjection(
    { id: "commit-focus-order", revision: 1, expectedAcceptedRevision: 0, state: state(true) },
    () => true,
  );
  initial.commit();
  initial.publish();
  input.focus();
  const order = [];
  input.addEventListener("blur", () => order.push("blur"));
  input.addEventListener("focusout", () => order.push("focusout"));
  const hidden = attachment.prepareProjection(
    { id: "commit-focus-order", revision: 2, expectedAcceptedRevision: 1, state: state(false) },
    () => true,
  );
  order.push("commit-enter");
  hidden.commit();
  order.push("commit-exit");
  await new Promise((resolve) => setTimeout(resolve, 0));
  attachment.dispose();
  frame.remove();
  return order;
}

export function mountDomWindowFocusContract() {
  const host = document.createElement("div");
  document.body.append(host);
  let reenter = false;
  /** @type {ReturnType<ReturnType<typeof createDomUiEnvironment>["mount"]>} */
  let mounted;
  const field = new Input().ariaLabel("Window focus contract").value("semantic");
  const root = new Window({ frame: { name: "Focus contract", width: 260, height: 120 } }).child(
    field,
  );
  field.onFocusEvent((event) => {
    if (!event.focused && reenter) {
      reenter = false;
      root.setVisibility(true);
      mounted.flush();
      field.focus(true);
    }
  });
  const environment = createDomUiEnvironment(host);
  mounted = environment.mount(root);
  root.setVisibility(true);
  mounted.flush();
  const frame = host.querySelector(".yore-window");
  const body = frame?.querySelector(".yore-window-body");
  const input = body?.shadowRoot?.querySelector('input[aria-label="Window focus contract"]');
  if (
    !(input instanceof HTMLInputElement) ||
    !(frame instanceof HTMLElement) ||
    !(body instanceof HTMLElement)
  )
    throw new Error("Window focus contract was not realized");
  const flush = () => {
    mounted.flush();
  };
  const deeplyFocused = () => {
    let active = document.activeElement;
    while (active instanceof HTMLElement && active.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement;
    return active === input;
  };
  window.__windowFocusContract = {
    read: () => ({
      value: input.value,
      focused: deeplyFocused(),
      rootInert: frame.inert,
      bodyInert: body.inert,
    }),
    hide: () => {
      root.setVisibility(false);
      flush();
    },
    show: () => {
      root.setVisibility(true);
      flush();
    },
    minimize: () => {
      root.applyFrameState({ minimized: true });
      flush();
    },
    restore: () => {
      root.applyFrameState({ minimized: false });
      flush();
    },
    close: () => {
      root.applyFrameState({ closed: true });
      flush();
    },
    reopen: () => {
      root.applyFrameState({ closed: false, visible: true });
      flush();
    },
    collapse: () => {
      root.applyFrameState({ collapsed: true });
      flush();
    },
    expand: () => {
      root.applyFrameState({ collapsed: false });
      flush();
    },
    hideAndReenter: () => {
      reenter = true;
      root.setVisibility(false);
      flush();
    },
    dispose: () => {
      environment.dispose();
      host.remove();
      delete window.__windowFocusContract;
    },
  };
}

/** Real WidgetRoot drag cancellation, including reentry while a native pointer is down. */
export function mountDomWindowLegacyReleaseContract() {
  const host = document.createElement("div");
  document.body.append(host);
  const gesture = new Box().ariaLabel("Legacy release drag target").w(200).h(60);
  const root = new Window({ frame: { name: "Legacy release", width: 240, height: 100 } }).child(
    gesture,
  );
  const environment = createDomUiEnvironment(host);
  const mounted = environment.mount(root);
  root.reveal(false);
  mounted.flush();
  const system = windowSystem(root);
  const element = host
    .querySelector(".yore-window-body")
    ?.shadowRoot?.querySelector('[aria-label="Legacy release drag target"]');
  if (!(element instanceof HTMLElement))
    throw new Error("Legacy release drag target was not realized");
  /** @type {"none"|"reenter"|"throw"} */
  let mode = "none";
  const state = { starts: 0, moves: 0, cancels: 0, pointerId: 0, x: 0, y: 0 };
  const injectedError = new Error("injected legacy cancel failure");
  gesture.onDrag((event) => {
    state.pointerId = event.pointerId;
    state.x = event.clientX;
    state.y = event.clientY;
    if (event.phase === "start") state.starts++;
    if (event.phase === "move") state.moves++;
    if (event.phase !== "cancel") return;
    state.cancels++;
    if (mode === "throw") throw injectedError;
    if (mode === "reenter") {
      root.setVisibility(true);
      mounted.flush();
      // A replacement stream starts during cancellation of the old stream.
      // The browser pointer is still down, so this exercises real capture.
      element.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          composed: true,
          pointerId: event.pointerId,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: 1,
          clientX: event.clientX,
          clientY: event.clientY,
        }),
      );
    }
  });
  mounted.flush();
  return {
    read: () => ({
      ...state,
      revision: system.frameStateRevision(),
      captured: element.hasPointerCapture(state.pointerId),
    }),
    cancelAndReenter() {
      mode = "reenter";
      const before = system.frameStateRevision();
      root.setVisibility(false);
      mounted.flush();
      return {
        before,
        after: system.frameStateRevision(),
        captured: element.hasPointerCapture(state.pointerId),
      };
    },
    cancelAndThrow() {
      mode = "throw";
      /** @type {unknown} */
      let originalError;
      try {
        root.setVisibility(false);
        mounted.flush();
      } catch (error) {
        originalError = error;
      }
      const errors =
        originalError instanceof AggregateError
          ? /** @type {unknown[]} */ (originalError.errors)
          : [originalError];
      return {
        originalError:
          errors.find((error) => error === injectedError) === injectedError
            ? injectedError.message
            : null,
        captured: element.hasPointerCapture(state.pointerId),
      };
    },
    show() {
      mode = "none";
      root.setVisibility(true);
      mounted.flush();
    },
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

export function runIntegratedDomWindowFrameProjectionContract() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = new Window({ frame: { name: "Integrated projection", width: 320, height: 300 } });
  const frameNode = windowFrameNode(root);
  const renderer = new DomWidgetRenderer();
  let operation = 0;
  const inputs = new Proxy(
    { groupNamespace: "window-projection" },
    {
      get(target, key) {
        if (key in target) {
          const value = /** @type {unknown} */ (Reflect.get(target, key));
          return value;
        }
        if (
          key === "beginButtonOperation" ||
          key === "beginCheckOperation" ||
          key === "beginSliderOperation"
        )
          return () => ++operation;
        if (key === "requestFocus") return () => "confirmed";
        return () => ({ handled: false, nativeDefault: "allow", effect: { type: "none" } });
      },
    },
  );
  const snapshot = widgetKernel(frameNode).snapshot();
  const tree = renderer.mount(snapshot, host, () => {}, inputs);
  const state = (changes = {}) => ({
    visible: true,
    minimized: false,
    active: true,
    closed: false,
    collapsed: false,
    maximized: false,
    taskButtonHidden: false,
    attention: false,
    offDesktop: false,
    pinned: false,
    unsaved: false,
    ...changes,
  });
  /** @param {number} revision
   * @param {number} expectedAcceptedRevision
   * @param {Parameters<DomWidgetRenderer["prepareWindowFrameProjection"]>[1]["state"]} value */
  const project = (revision, expectedAcceptedRevision, value) => {
    const prepared = renderer.prepareWindowFrameProjection(tree, {
      id: frameNode.id,
      revision,
      expectedAcceptedRevision,
      state: value,
    });
    prepared.commit();
    prepared.publish();
  };
  project(1, 0, state());
  project(2, 1, state({ collapsed: true }));
  const frame = host.querySelector("section.yore-window");
  const oldBody = frame?.querySelector(".yore-window-body");
  if (!(frame instanceof HTMLElement) || !(oldBody instanceof HTMLElement))
    throw new Error("integrated Window frame was not realized");
  renderer.apply(tree, [
    {
      type: "layout",
      id: frameNode.id,
      changes: { height: { unit: "px", value: 420 } },
    },
  ]);
  const collapsedHeight = `${String(Math.round(Number.parseFloat(frame.style.height)))}px`;

  /** @param {Parameters<DomWidgetRenderer["mount"]>[0]} node
   * @returns {Parameters<DomWidgetRenderer["mount"]>[0]} */
  const replaceBody = (node) => {
    if (node.kind === "window-body") return { ...node, id: `${String(node.id)}:replacement` };
    return { ...node, children: node.children.map(replaceBody) };
  };
  const replacementChildren = snapshot.children.map(replaceBody);
  const pendingOldBody = renderer.prepareWindowFrameProjection(tree, {
    id: frameNode.id,
    revision: 3,
    expectedAcceptedRevision: 2,
    state: state(),
  });
  renderer.apply(tree, [{ type: "children", id: frameNode.id, children: replacementChildren }]);
  let replacementRejected = false;
  try {
    pendingOldBody.commit();
  } catch {
    replacementRejected = true;
  }
  pendingOldBody.rollback();
  const replacementBody = frame.querySelector(".yore-window-body");
  const newBody = replacementBody instanceof HTMLElement ? replacementBody : null;
  const replacement = {
    rejected: replacementRejected,
    replaced: newBody !== oldBody,
    newBodyInert: newBody?.inert,
    newBodyHeight: newBody?.style.height,
    oldBodyInert: oldBody.inert,
  };
  project(4, 2, state());
  const expandedHeight = frame.style.height;
  renderer.unmount(tree);
  host.remove();
  return { collapsedHeight, expandedHeight, replacement };
}

export async function runDomWindowFrameProjectionContract() {
  const frame = document.createElement("section");
  const titlebar = document.createElement("div");
  titlebar.className = "yore-titlebar";
  titlebar.style.height = "20px";
  titlebar.style.flexShrink = "0";
  // The raw attachment bypasses the renderer's frameRootBase border styling.
  frame.style.borderBottom = "1px solid transparent";
  const body = document.createElement("div");
  body.className = "yore-window-body";
  body.style.height = "280px";
  frame.append(titlebar, body);
  document.body.append(frame);
  const attachment = new DomWindowFrameAttachment(
    frame,
    { name: "Projection probe", width: 320, height: 300 },
    () => {
      throw new Error("projection emitted a frame event");
    },
  );
  attachment.bindChildren(
    new Map([
      ["window-titlebar", titlebar],
      ["window-body", body],
    ]),
    [body],
  );
  let current = true;
  const state = (changes = {}) => ({
    visible: true,
    minimized: false,
    active: true,
    closed: false,
    collapsed: false,
    maximized: false,
    taskButtonHidden: false,
    attention: false,
    offDesktop: false,
    pinned: false,
    unsaved: false,
    ...changes,
  });
  /** @param {number} revision
   * @param {number} expectedAcceptedRevision
   * @param {Parameters<DomWidgetRenderer["prepareWindowFrameProjection"]>[1]["state"]} value */
  const prepare = (revision, expectedAcceptedRevision, value) =>
    attachment.prepareProjection(
      { id: "projection-window", revision, expectedAcceptedRevision, state: value },
      () => current,
    );
  const initial = prepare(1, 0, state());
  initial.commit();
  initial.publish();
  // Measure titlebar layout after the real opening presence motion settles.
  await new Promise((resolve) => setTimeout(resolve, 400));

  const collapsed = prepare(2, 1, state({ collapsed: true }));
  collapsed.commit();
  collapsed.publish();
  const expanded = prepare(3, 2, state());
  expanded.commit();
  expanded.publish();
  const rollbackDuringExpand = prepare(4, 3, state({ collapsed: true }));
  rollbackDuringExpand.commit();
  rollbackDuringExpand.rollback();
  await new Promise((resolve) => setTimeout(resolve, 240));
  const rollback = {
    collapsed: frame.classList.contains("collapsed"),
    height: frame.style.height,
    bodyHeight: body.style.height,
    bodyTransition: body.style.transition,
    inert: body.inert,
  };

  const collapseAgain = prepare(5, 3, state({ collapsed: true }));
  collapseAgain.commit();
  collapseAgain.publish();
  const collapsedPhysicalHeight = frame.style.height;
  attachment.applyAuthoredLayout(() => {
    frame.style.height = "420px";
  }, true);
  const authoredWhileCollapsed = {
    physicalHeight: frame.style.height,
    retainedPhysicalHeight: collapsedPhysicalHeight,
  };
  const expandLatest = prepare(6, 5, state());
  expandLatest.commit();
  expandLatest.publish();
  await new Promise((resolve) => setTimeout(resolve, 240));
  authoredWhileCollapsed.expandedHeight = frame.style.height;

  const replacedBodyProjection = prepare(7, 6, state({ collapsed: true }));
  const replacementBody = document.createElement("div");
  replacementBody.className = "yore-window-body";
  frame.replaceChild(replacementBody, body);
  attachment.bindChildren(
    new Map([
      ["window-titlebar", titlebar],
      ["window-body", replacementBody],
    ]),
    [replacementBody],
  );
  let replacedBodyRejected = false;
  try {
    replacedBodyProjection.commit();
  } catch {
    replacedBodyRejected = true;
  }
  replacedBodyProjection.rollback();
  const replacementProjection = prepare(8, 6, state());
  replacementProjection.commit();
  replacementProjection.publish();
  const replacementBodyAvailable = !replacementBody.inert;

  const pinned = prepare(9, 8, state({ pinned: true }));
  pinned.commit();
  pinned.publish();
  if (!frame.hasAttribute("sticky") || !frame.hasAttribute("no-task-button"))
    throw new Error("pinned Window presentation was not realized");
  const taskButtonHidden = prepare(10, 9, state({ taskButtonHidden: true }));
  taskButtonHidden.commit();
  taskButtonHidden.publish();
  if (frame.hasAttribute("sticky") || !frame.hasAttribute("no-task-button"))
    throw new Error("task-button Window presentation was not realized independently");
  const ordinary = prepare(11, 10, state());
  ordinary.commit();
  ordinary.publish();
  if (frame.hasAttribute("sticky") || frame.hasAttribute("no-task-button"))
    throw new Error("ordinary Window presentation retained policy attributes");

  const stale = prepare(12, 11, state({ visible: false }));
  current = false;
  let staleCommitRejected = false;
  try {
    stale.commit();
  } catch {
    staleCommitRejected = true;
  }
  stale.rollback();
  stale.publish();
  const staleDidNotWrite = frame.classList.contains("visible");

  attachment.dispose();
  frame.remove();
  return {
    rollback,
    authoredWhileCollapsed,
    replacedBodyRejected,
    replacementBodyAvailable,
    staleCommitRejected,
    staleDidNotWrite,
  };
}

export async function runRetainedDomContract() {
  const { WidgetNode, retainedWidgets, reactive } = retainedModules();
  const { Box, Button, Checkbox, Text, Progress, Select, Slider } = retainedWidgets;
  const { signal } = reactive;
  const routedEvents = [];
  const controlEvents = [];
  const labeledPresses = [];
  /** @type {{bounds:{left:number,top:number,right:number,bottom:number}|null}} */
  const compoundCapture = { bounds: null };
  const gestureEvents = [];
  const host = document.createElement("div");
  host.id = "retained-dom-contract-host";
  host.style.cssText = "position:fixed;left:20px;top:20px;width:500px;height:400px;z-index:200000";
  document.body.append(host);

  const field = new WidgetNode("text-field")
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
    .onFocusEvent((event) => routedEvents.push(`focus:${String(event.focused)}`));
  const left = new WidgetNode("column").append(field);
  const right = new WidgetNode("column");

  const first = new WidgetNode("text").content({ text: "first" });
  const second = new WidgetNode("text").content({ text: "second" });
  const third = new WidgetNode("text").content({ text: "third" });
  const list = new WidgetNode("list").append(first).append(second).append(third);
  const save = new WidgetNode("button").content({ text: "Save" }).onPressEvent(() => {
    routedEvents.push("press:save");
    return { type: "consume" };
  });
  const compoundButton = new Button()
    .w(140)
    .justify("start")
    .padX(12)
    .ariaLabel("Contract compound button")
    .tooltip("Contract tooltip")
    .child(new Text("Open compound"))
    .onClick((event) => {
      compoundCapture.bounds = event.bounds;
    });

  const tall = new WidgetNode("box").layout({ height: { unit: "px", value: 240 } });
  const scroller = new WidgetNode("scroll-view")
    .layout({ height: { unit: "px", value: 50 }, overflowY: "scroll" })
    .semantics({ label: "Contract scroller" })
    .append(tall);
  const grid = new Box()
    .flow("grid")
    .gridColumns(3)
    .gap(5)
    .alignContent("start")
    .ariaLabel("Base grid")
    .children([new Text("one"), new Text("two"), new Text("three")]);
  const stack = new Stack()
    .h(30)
    .ariaLabel("Base stack")
    .child(new Box().ariaLabel("Stack overlay"));
  const heading = new Text("Base heading").style("heading2");
  const separator = new Separator();
  const checkbox = new Checkbox()
    .ariaLabel("Contract checkbox")
    .onChange((value) => controlEvents.push(`checked:${String(value)}`));
  const labeledCheckbox = new Checkbox("Labeled choice").onClick(() =>
    labeledPresses.push("press"),
  );
  const slider = new Slider(25, 0, 100, 5)
    .ariaLabel("Contract slider")
    .onInput((value) => controlEvents.push(`slider:${String(value)}`));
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
    .onWheel((event) => gestureEvents.push(`wheel:${String(event.deltaY)}:${event.unit}`))
    .onDrag((event) =>
      gestureEvents.push(`drag:${event.phase}:${String(event.deltaX)}:${String(event.deltaY)}`),
    );
  const collectionItems = signal(
    Array.from({ length: 200 }, (_, index) => ({
      id: `item-${String(index)}`,
      label: `Item ${String(index)}`,
    })),
  );
  /** @type {(string|number|null)[]} */
  const collectionPicks = [];
  const collection = new ListView()
    .bindRows(collectionItems)
    .onChange((id) => collectionPicks.push(id))
    .h(80)
    .ariaLabel("Contract collection");
  const root = new WidgetNode("column")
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

  const environment = createDomUiEnvironment(host);
  const mounted = environment.mount(root);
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
    fired: compoundCapture.bounds !== null,
    matchesButton:
      compoundCapture.bounds !== null &&
      Math.abs(compoundCapture.bounds.left - compoundRect.left) < 0.01 &&
      Math.abs(compoundCapture.bounds.top - compoundRect.top) < 0.01 &&
      Math.abs(compoundCapture.bounds.right - compoundRect.right) < 0.01 &&
      Math.abs(compoundCapture.bounds.bottom - compoundRect.bottom) < 0.01,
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
  checkboxElement.click();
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
      element.shadowRoot?.textContent.includes("Completed"),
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
  reorderedRows[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  reorderedRows[2].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  collection.flush();
  const clickSelection = [...collectionPicks];
  const ariaSelected = reorderedRows.filter(
    (row) => row.getAttribute("aria-selected") === "true",
  ).length;
  collectionElement.focus();
  const collectionState = {
    count: reorderedRows.length,
    identities,
    updatedLabel,
    scrollPreserved,
    clickSelection,
    ariaSelected,
    focused: document.activeElement === collectionElement,
  };
  compoundElement.dispatchEvent(new PointerEvent("pointerenter"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const tooltipElement = document.querySelector(".yore-tooltip");
  const tooltipState = {
    title: compoundElement.title,
    text: tooltipElement?.textContent ?? null,
    open: tooltipElement?.classList.contains("open") ?? false,
    closedAfterLeave: false,
  };
  compoundElement.dispatchEvent(new PointerEvent("pointerleave"));
  tooltipState.closedAfterLeave = !tooltipElement?.classList.contains("open");
  environment.dispose();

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

// Native Button contract fixture. Trusted input is supplied by the retained
// browser runner; this module only exposes toolkit state and native observations.
export function mountRetainedButtonContract() {
  const { retainedWidgets } = retainedModules();
  const { Box, Button, Text } = retainedWidgets;
  const form = document.createElement("form");
  form.id = "retained-button-contract-host";
  form.style.cssText =
    "position:fixed;left:20px;top:20px;z-index:2147483647;display:flex;gap:8px;padding:8px;background:white";
  const secondForm = document.createElement("form");
  secondForm.style.cssText = form.style.cssText;
  secondForm.style.top = "120px";
  const host = document.createElement("div");
  const nativeInput = document.createElement("input");
  nativeInput.name = "proof";
  nativeInput.value = "initial";
  nativeInput.defaultValue = "initial";
  form.append(nativeInput, host);
  document.body.append(form, secondForm);

  const state = {
    pointerResponse: "none",
    keyResponse: "none",
    pressResponse: "none",
    presses: 0,
    submits: 0,
    resets: 0,
    nativeClicks: 0,
    formClicks: 0,
    reparentOnPress: false,
    appendStatusOnPress: false,
    semanticFocused: false,
    trace: /** @type {string[]} */ ([]),
  };
  /** @param {{preventDefault():void,consume():void}} event
   * @param {string} mode */
  const respond = (event, mode) => {
    if (mode === "prevent-default") event.preventDefault();
    else if (mode === "consume") event.consume();
  };
  const submit = new Button("Contract submit")
    .type("submit")
    .onPointer((event) => {
      state.trace.push(`pointer:${event.phase}`);
      if (state.pointerResponse === event.phase) return { type: "prevent-default" };
      if (state.pointerResponse === `consume-${event.phase}`) return { type: "consume" };
    })
    .onKeyEvent(() =>
      state.keyResponse === "stop-propagation" ? { type: "stop-propagation" } : undefined,
    )
    .onFocusEvent((event) => {
      state.semanticFocused = event.focused;
    })
    .onClick((event) => {
      state.trace.push("press");
      state.presses++;
      respond(event, state.pressResponse);
      if (state.reparentOnPress) {
        state.reparentOnPress = false;
        alternate.append(submit);
        secondForm.append(host);
        root.flush();
      }
      if (state.appendStatusOnPress) {
        state.appendStatusOnPress = false;
        alternate.append(new Text("Unrelated status"));
        root.flush();
      }
    });
  widgetKernel(submit).onPressEvent(() =>
    state.pressResponse === "stop-propagation" ? { type: "stop-propagation" } : undefined,
  );
  const reset = new Button("Contract reset").type("reset").onClick(() => {
    state.trace.push("reset-press");
    state.presses++;
  });
  const source = new Box().flexRow().gap(8).children([submit, reset]);
  const alternate = new Box().flexRow().gap(8);
  const root = new Box().children([source, alternate]);
  const environment = createDomUiEnvironment(host);
  environment.mount(root);
  const submitElement = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "Contract submit",
  );
  const resetElement = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "Contract reset",
  );
  if (
    !(submitElement instanceof HTMLButtonElement) ||
    !(resetElement instanceof HTMLButtonElement)
  ) {
    environment.dispose();
    form.remove();
    throw new Error("native Button contract was not realized");
  }
  submitElement.addEventListener("click", (event) => {
    state.nativeClicks++;
    state.trace.push(`native-click:${event.isTrusted ? "trusted" : "programmatic"}`);
  });
  form.addEventListener("click", () => {
    state.formClicks++;
    state.trace.push("form-click");
  });
  form.addEventListener("submit", (event) => {
    state.submits++;
    state.trace.push("submit");
    event.preventDefault();
  });
  secondForm.addEventListener("submit", (event) => {
    state.submits++;
    state.trace.push("submit-second");
    event.preventDefault();
  });
  form.addEventListener("reset", () => {
    state.resets++;
    state.trace.push("reset");
  });

  return {
    read: () => ({
      ...state,
      trace: [...state.trace],
      focused: document.activeElement === submitElement,
      focusedLabel:
        document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null,
      value: nativeInput.value,
    }),
    resetState() {
      state.pointerResponse = "none";
      state.keyResponse = "none";
      state.pressResponse = "none";
      state.reparentOnPress = false;
      state.appendStatusOnPress = false;
      state.presses = 0;
      state.submits = 0;
      state.resets = 0;
      state.nativeClicks = 0;
      state.formClicks = 0;
      state.trace.length = 0;
      nativeInput.value = "changed";
      nativeInput.focus();
    },
    /** @param {string} value */
    setPointerResponse(value) {
      state.pointerResponse = value;
    },
    /** @param {string} value */
    setKeyResponse(value) {
      state.keyResponse = value;
    },
    /** @param {string} value */
    setPressResponse(value) {
      state.pressResponse = value;
    },
    activateSubmit: () => submit.activate(),
    activateReset: () => reset.activate(),
    /** @param {boolean} value */
    disableSubmit: (value) => submit.enabled(!value),
    reparentSubmitOnPress: () => {
      state.reparentOnPress = true;
    },
    appendStatusOnPress: () => {
      state.appendStatusOnPress = true;
    },
    focusSubmit: () => submit.focus(),
    removeAndReinsertFocusedSubmit() {
      submit.focus();
      source.remove(submit);
      source.append(submit);
      root.flush();
    },
    dispose() {
      environment.dispose();
      form.remove();
      secondForm.remove();
    },
  };
}

export function mountRetainedWindowButtonLifecycle() {
  const { Box, Button, Window } = retainedModules().retainedWidgets;
  const host = document.createElement("div");
  document.body.append(host);
  const state = { presses: 0, semanticFocused: false };
  const button = new Button("Window lifecycle button")
    .onFocusEvent((event) => {
      state.semanticFocused = event.focused;
    })
    .onClick(() => {
      state.presses++;
    });
  const body = new Box().child(button);
  const root = new Window({
    frame: { name: "Window Button Lifecycle", width: 280, height: 100 },
  }).child(body);
  const environment = createDomUiEnvironment(host);
  environment.mount(root);
  // This fixture owns a standalone host, so admit its initial Window before
  // testing focus retention across child detach/reinsert.
  root.reveal(false);
  const focusedElement = () => {
    let active = document.activeElement;
    while (active instanceof HTMLElement && active.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement;
    return active;
  };
  return {
    removeAndReinsert() {
      button.focus();
      body.remove(button);
      body.append(button);
      root.flush();
    },
    read: () => ({
      presses: state.presses,
      semanticFocused: state.semanticFocused,
      physicallyFocused: focusedElement()?.textContent === "Window lifecycle button",
    }),
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

export function mountRetainedTreeContract() {
  const { retainedWidgets } = retainedModules();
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

  /** @type {NonNullable<globalThis.Window["__retainedTreeState"]>} */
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
    .onToggle((id, expanded) => state.toggles.push(`${id}:${String(expanded)}`))
    .onContext((detail) => state.contexts.push(`${detail.kind}:${detail.id}`))
    .onKeys((event) => {
      state.keys.push(event.key);
      if (event.key === "Delete") event.preventDefault();
    })
    .onMove((source, target) => state.moves.push(`${source}->${target ?? "root"}`));
  const environment = createDomUiEnvironment(host);
  environment.mount(tree);
  const alpha = host.querySelector('[role="treeitem"][aria-label="Alpha.txt"]');
  if (!(alpha instanceof HTMLElement)) throw new Error("retained Tree rows were not realized");

  window.__retainedTreeState = state;
  window.__retainedTreeAlpha = alpha;
  window.__retainedTreeIdentity = () =>
    host.querySelector('[role="treeitem"][aria-label="Alpha.txt"]') === alpha;
  window.__retainedTreeDispose = () => {
    environment.dispose();
    host.remove();
  };

  return {
    labels: [...host.querySelectorAll('[role="treeitem"]')].map((row) => row.ariaLabel),
    rowHeight: alpha.getBoundingClientRect().height,
    alphaPaddingLeft: getComputedStyle(alpha).paddingLeft,
    scrollbar: getComputedStyle(host.querySelector('[role="tree"]')).scrollbarWidth,
    scrollbarSkin: host.querySelector('[role="tree"]').getAttribute("data-yore-scrollbar"),
  };
}

export function mountRetainedSplitViewContract(seedStorage = true) {
  const { retainedWidgets, reactive } = retainedModules();
  const { Box, Text, SplitView } = retainedWidgets;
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
    .background(retainedWidgets.accent(0.08))
    .child(new Text("Pixel pane A").p(8));
  const pixelB = new Box()
    .grow()
    .ariaLabel("Split pixel pane B")
    .background(retainedWidgets.accent(0.03))
    .child(new Text("Pixel pane B").p(8));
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
    .background(retainedWidgets.accent(0.08))
    .child(new Text("Ratio pane A").p(8));
  const ratioB = new Box()
    .grow()
    .ariaLabel("Split ratio pane B")
    .background(retainedWidgets.accent(0.03))
    .child(new Text("Ratio pane B").p(8));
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
  const environment = createDomUiEnvironment(host);
  environment.mount(root);
  const pixelElement = host.querySelector('[aria-label="Split pixel pane A"]');
  const ratioElement = host.querySelector('[aria-label="Split ratio pane A"]');
  if (!(pixelElement instanceof HTMLElement) || !(ratioElement instanceof HTMLElement)) {
    throw new Error("retained SplitView panes were not realized");
  }

  const state = () => {
    const separators = host.querySelectorAll('[role="separator"]');
    const pixelDivider = Array.from(separators).at(0);
    const ratioDivider = Array.from(separators).at(1);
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
    environment.dispose();
    host.remove();
  };
  return state();
}

export function mountRetainedRailFilterContract() {
  const { retainedWidgets, reactive } = retainedModules();
  const { Box, Text, SearchField, Sidebar } = retainedWidgets;
  const { signal } = reactive;
  const current = signal("all");
  const query = signal("");
  /** @type {{changes:string[],contexts:string[]}} */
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

  const sidebar = new Sidebar([
    {
      header: "Categories",
      items: [
        { id: "all", label: "All Programs", count: 12 },
        {
          id: "games",
          label: "Games",
          trailing: new Text("new").opacity(0.6),
        },
        { id: "empty", label: "No programs", disabled: true },
      ],
    },
  ])
    .bindValue(current)
    .onChange((value) => {
      state.changes.push(value);
    })
    .onItemContextMenu((event) => {
      if (event.id === "games")
        state.contexts.push(`${String(event.clientX)}:${String(event.clientY)}`);
    })
    .w(180)
    .h(238);
  const search = new SearchField({ placeholder: "Search programs" })
    .bindValue(query)
    .onInput((value) => {
      query.set(value);
    })
    .w(290);
  const content = new Box()
    .grow()
    .p(12)
    .child(search)
    .child(new Text("Filter contract").mT(16).opacity(0.6));
  const root = new Box().flexRow().items("stretch").fill().gap(12).children([sidebar, content]);
  const environment = createDomUiEnvironment(host);
  environment.mount(root);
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
    environment.dispose();
    host.remove();
  };
  return read();
}

export function mountRetainedReorderContract() {
  const { retainedWidgets } = retainedModules();
  const { Box, Button, Text } = retainedWidgets;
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

  /** @type {NonNullable<globalThis.Window["__retainedReorderState"]>} */
  const state = { reorders: [], protectedPresses: 0, drags: [] };
  /** @type {Map<string, Box>} */
  const items = new Map();
  /** @param {string} id
   * @param {string} label */
  const makeItem = (id, label) => {
    const item = new Box()
      .flexRow()
      .w(120)
      .h(32)
      .padX(6)
      .gap(4)
      .border(retainedWidgets.accent(0.3))
      .background(retainedWidgets.accent(0.08))
      .ariaLabel(`Reorder ${label}`)
      .reorderItem(id)
      .onDrag((event) => state.drags.push(`${id}:${event.phase}:${String(event.deltaX)}`))
      .child(new Text(label).grow());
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
    .reorderable()
    .onItemReorder(({ item: source, target, after }) => {
      state.reorders.push(`${source}:${target}:${String(after)}`);
      const from = order.indexOf(source);
      if (from < 0) return;
      order.splice(from, 1);
      let to = order.indexOf(target);
      if (to < 0) return;
      if (after) to += 1;
      order.splice(to, 0, source);
      strip.replaceChildren(
        order.map((id) => required(items.get(id), `Missing reorder item ${id}`)),
      );
    })
    .children([makeItem("alpha", "Alpha"), makeItem("beta", "Beta"), makeItem("gamma", "Gamma")]);
  const environment = createDomUiEnvironment(host);
  environment.mount(strip);
  const alpha = host.querySelector('[aria-label="Reorder Alpha"]');
  if (!(alpha instanceof HTMLElement)) throw new Error("retained reorder items were not realized");

  window.__retainedReorderState = state;
  window.__retainedReorderAlpha = alpha;
  window.__retainedReorderIdentity = () =>
    host.querySelector('[aria-label="Reorder Alpha"]') === alpha;
  window.__retainedReorderDispose = () => {
    environment.dispose();
    host.remove();
  };
  return {
    labels: [...host.querySelectorAll('[aria-label^="Reorder "]')].map((item) =>
      item.getAttribute("aria-label"),
    ),
  };
}

export function mountRetainedIconGridContract() {
  const { retainedWidgets } = retainedModules();
  const { Box, IconGrid, Text } = retainedWidgets;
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

  /** @type {NonNullable<globalThis.Window["__retainedIconGridState"]>} */
  const state = { selections: [], opens: [], contexts: [], emptyContexts: [], keys: [] };
  /** @param {string} glyph
   * @param {string} label */
  const tileContent = (glyph, label) =>
    new Box()
      .flexCol()
      .items("center")
      .gap(5)
      .child(new Text(glyph).size(28).lineHeight(1))
      .child(new Text(label).size(14));
  const grid = new IconGrid()
    .fill()
    .tile(tileContent("▣", "Documents"), { id: "documents", selected: true })
    .tile(tileContent("♫", "Music"), { id: "music" })
    .tile(tileContent("▧", "Pictures"), { id: "pictures" })
    .onOpen((id) => {
      if (id !== "readonly") state.opens.push(id);
    })
    .onTileContextMenu(({ id, x, y }) => {
      if (id !== "readonly")
        state.contexts.push(`${id}:${String(Math.round(x))}:${String(Math.round(y))}`);
    })
    .tile(tileContent("◇", "Read only"), { id: "readonly", selectable: false })
    .onSelectionChange((ids) => state.selections.push([...ids].sort().join(",")))
    .onEmptyContextMenu(({ x, y }) =>
      state.emptyContexts.push(`${String(Math.round(x))}:${String(Math.round(y))}`),
    );
  const environment = createDomUiEnvironment(host);
  const offKeys = environment.services.keyboard.push("retained-icon-grid-contract", (event) => {
    const handled = grid.handleKey({
      key: event.key,
      shiftKey: event.shift,
      altKey: event.alt,
      ctrlKey: event.ctrl,
      metaKey: event.meta,
    });
    state.keys.push(`${event.key}:${String(handled)}`);
    return handled;
  });
  grid.own(offKeys);
  environment.mount(grid);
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
    environment.dispose();
    host.remove();
  };
  return {
    labels: [...host.querySelectorAll('[role="gridcell"]')].map((tile) => tile.textContent.trim()),
    columnTemplate: getComputedStyle(host.querySelector('[role="grid"]')).gridTemplateColumns,
    selected: [...grid.selectedIds()],
  };
}

export function mountRetainedVirtualListContract() {
  const { retainedWidgets, reactive } = retainedModules();
  const { Text, ListView } = retainedWidgets;
  const { onCleanup, signal } = reactive;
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
      id: `row-${String(index)}`,
      label: `Library row ${String(index)}`,
    })),
  );
  /** @type {NonNullable<globalThis.Window["__retainedVirtualState"]>} */
  const state = { renders: 0, disposals: 0, presses: [] };
  const list = new ListView()
    .virtual({ estimateSize: 24, overscan: 2 })
    .onRowNeeded(({ key, index, row }) => {
      const item = items.get()[index];
      state.renders++;
      onCleanup(() => state.disposals++);
      row
        .h(24)
        .padY(0)
        .padX(8)
        .borderBottom(retainedWidgets.accent(0.12))
        .onClick(() => state.presses.push(key))
        .child(new Text().tabularNums().text(`${String(index + 1)}. ${item.label}`));
    })
    .bindRows(items)
    .fill();
  const environment = createDomUiEnvironment(host);
  environment.mount(list);

  window.__retainedVirtualList = list;
  window.__retainedVirtualItems = items;
  window.__retainedVirtualState = state;
  // The fixture is body-mounted, outside the desktop's pointer routing, so
  // a row is pressed from inside the page (as the collection contract does).
  window.__retainedVirtualPress = (label) => {
    const row = [...host.querySelectorAll('[role="option"]')].find((row) =>
      row.textContent.includes(label),
    );
    if (!row) throw new Error(`no rendered row reads ${label}`);
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    return row.textContent;
  };
  window.__retainedVirtualCapture = (label) => {
    window.__retainedVirtualCaptured = [...host.querySelectorAll('[role="option"]')].find((row) =>
      row.textContent.includes(label),
    );
  };
  window.__retainedVirtualIdentity = (label) =>
    [...host.querySelectorAll('[role="option"]')].find((row) => row.textContent.includes(label)) ===
    window.__retainedVirtualCaptured;
  window.__retainedVirtualDispose = () => {
    environment.dispose();
    host.remove();
  };
  return {
    range: list.visibleRange(),
    rendered: host.querySelectorAll('[role="option"]').length,
    spacerHeight: host.querySelector('[role="listbox"] > div').getBoundingClientRect().height,
  };
}
