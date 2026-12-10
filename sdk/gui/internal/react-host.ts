// react-host.ts — the React host renderer whose host instances are YoreUI
// widgets (react-reconciler, mutation mode, no hydration, no React DOM).
//
// A host component is a widget class plus a little policy (HostSpec). React
// props reach the widget through its own public fluent API, read by name:
//
//   - `onX={fn}` subscribes ONE trampoline per event the first time the prop
//     appears; the trampoline calls the prop's current value, so a new closure
//     on every render never resubscribes. When the prop goes away (or is
//     `undefined`) the subscription is taken back (`captureSubscriptions`),
//     with what it declared: a Button without `onClick` is no press target.
//   - any other prop `k` calls `widget.k(value)`: `true` on a method that
//     takes no required argument calls it bare (`grow`, `flexCol`), an array
//     on a method with two or more required arguments is spread (`move`),
//     anything else is the one argument (`text`, `checked`, `p`).
//   - a prop that goes away is put back to what the widget's reader (`getK`
//     / `isK`) said before the prop was first set; a method with no reader
//     keeps the last value (logged once per class and prop).
//   - a setter is skipped when the reader already holds the value, so a
//     controlled Input re-set to the text the user just typed is left alone.
//
// Children: a `container` spec keeps an ordered list per instance and commits
// it with `replaceChildren` once per parent per commit. A spec with `textProp`
// takes string children as that prop instead (the facade joins string and
// number children before they reach here). Stray text becomes an inline
// `Text`. A removed child is disposed after its parent's list is committed
// (`replaceChildren` lets children leave without disposing them).
//
// Update priority: events run at React's discrete priority and the work they
// schedule is flushed before the trampoline returns, so state set in a click
// or a keystroke has reached the widgets by the time the toolkit's event
// dispatch continues. `runAsEvent` gives the same to a callback the facade
// subscribes itself (a list asking for a row as it scrolls).
//
// Portals: `createHostPortal(node, widget, key)` renders React children into
// a widget React did not make (a list's row, a split's pane, a layout's pane
// box), as part of the same tree — context, state and commit are the
// tree's. The widget's container record is kept per widget, so a portal
// into the same widget is the same portal render to render. Such widgets
// belong to someone else, who may dispose them while their portal is still
// mounted: a commit skips a disposed parent, and disposes nothing twice.

import {
  ConcurrentRoot,
  createContext,
  createReconciler,
  DefaultEventPriority,
  DiscreteEventPriority,
  NoEventPriority,
  type EventPriority,
  type HostConfig,
  type ReactNode,
  type Reconciler,
} from "../../../vendor/react/react.mjs";
import { captureSubscriptions, type CapturedSubscriptions } from "./listeners.ts";
import { Text } from "./widgets/text.ts";
import type { Widget } from "./widgets/widget.ts";

/** How a widget class becomes a host component. */
export interface HostSpec {
  /** A name for messages ("Box", "Button"). */
  readonly name: string;
  /** Builds the widget from the element's `args` prop (constructor arguments). */
  readonly make: (args: readonly unknown[]) => Widget;
  /** Whether element children become the widget's children. */
  readonly container: boolean;
  /** The prop string children set (`text`), when the widget takes text. */
  readonly textProp: string | null;
}

const specs = new Map<string, HostSpec>();

/**
 * Registers a host component's spec and returns the element type that names
 * it (React's host elements are typed by a string).
 */
export function registerHostSpec(spec: HostSpec): string {
  const tag = `yore:${spec.name}:${String(specs.size)}`;
  specs.set(tag, spec);
  return tag;
}

function specOf(tag: string): HostSpec {
  const spec = specs.get(tag);
  if (!spec) throw new Error(`[react-host] unknown host element ${tag}`);
  return spec;
}

/** An element's props as the host sees them. */
export type HostProps = Readonly<Record<string, unknown>>;

interface Parent {
  readonly widget: Widget;
  children: HostInstance[];
}

/** A mounted host element: its widget and what the host keeps for it. */
export interface HostInstance extends Parent {
  readonly spec: HostSpec;
  props: HostProps;
  /** Each event prop's trampoline subscription (it reads the current props). */
  readonly subscribed: Map<string, CapturedSubscriptions>;
  /** Reader values from before each prop was first set: what removal restores. */
  readonly defaults: Map<string, { value: unknown } | null>;
}

/** A widget React renders children into without having made it: a root's
 *  container, or a portal's. */
export interface HostContainer extends Parent {
  readonly kind: "container";
}

const portalContainers = new WeakMap<Widget, HostContainer>();

function containerOf(widget: Widget): HostContainer {
  let container = portalContainers.get(widget);
  if (!container) {
    container = { kind: "container", widget, children: [] };
    portalContainers.set(widget, container);
  }
  return container;
}

/** Props the host reads itself; never a widget method. */
const RESERVED = new Set(["args", "children", "key", "ref"]);

/** A method of a widget, looked up by a prop name. */
type WidgetMethod = (...args: readonly unknown[]) => unknown;

function methodOf(widget: Widget, name: string): WidgetMethod | null {
  // Reflective by design: a prop names one of the widget's own public
  // methods; the facade's types (sdk/gui/react.ts) limit which.
  const value: unknown = Reflect.get(widget, name);
  return typeof value === "function" ? (value as WidgetMethod) : null;
}

function capitalize(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function readerOf(widget: Widget, prop: string): WidgetMethod | null {
  const cap = capitalize(prop);
  for (const name of [`get${cap}`, `is${cap}`]) {
    const reader = methodOf(widget, name);
    if (reader && reader.length === 0) return reader;
  }
  return null;
}

function isEventProp(name: string): boolean {
  return (
    name.length > 2 && name.startsWith("on") && name.charAt(2) === name.charAt(2).toUpperCase()
  );
}

const warned = new Set<string>();
function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[react-host] ${message}`);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((item, index) => Object.is(item, b[index]));
}

function callSetter(instance: HostInstance, prop: string, value: unknown): void {
  const { widget, spec } = instance;
  const setter = methodOf(widget, prop);
  if (!setter) {
    warnOnce(`${spec.name}.${prop}`, `${spec.name} has no method "${prop}"; the prop is ignored.`);
    return;
  }
  const reader = readerOf(widget, prop);
  if (!instance.defaults.has(prop))
    instance.defaults.set(prop, reader ? { value: reader.call(widget) } : null);
  if (reader && sameValue(reader.call(widget), value)) return;
  if (value === true && setter.length === 0) setter.call(widget);
  else if (Array.isArray(value) && setter.length >= 2) setter.call(widget, ...(value as unknown[]));
  else setter.call(widget, value);
}

function resetProp(instance: HostInstance, prop: string): void {
  const saved = instance.defaults.get(prop);
  if (saved) {
    callSetter(instance, prop, saved.value);
    return;
  }
  warnOnce(
    `${instance.spec.name}.${prop}:reset`,
    `${instance.spec.name}.${prop} has no reader to restore; removing the prop keeps its last value.`,
  );
}

/** The priority React runs work at; events raise it to discrete. */
let currentPriority: EventPriority = NoEventPriority;

/**
 * Runs `fn` as an event does: updates it schedules run at React's discrete
 * priority and are flushed before this returns (inside a commit, at that
 * commit's end).
 */
export function runAsEvent<R>(fn: () => R): R {
  const previous = currentPriority;
  currentPriority = DiscreteEventPriority;
  try {
    return fn();
  } finally {
    currentPriority = previous;
    reconciler().flushSyncWork();
  }
}

function subscribe(instance: HostInstance, prop: string): void {
  if (instance.subscribed.has(prop)) return;
  const method = methodOf(instance.widget, prop);
  if (!method) {
    warnOnce(
      `${instance.spec.name}.${prop}`,
      `${instance.spec.name} has no event "${prop}"; the prop is ignored.`,
    );
    return;
  }
  const subscription = captureSubscriptions(() => {
    method.call(instance.widget, (...args: readonly unknown[]) => {
      const handler = instance.props[prop];
      if (typeof handler !== "function") return undefined;
      return runAsEvent(() => (handler as WidgetMethod)(...args));
    });
  });
  instance.subscribed.set(prop, subscription);
}

function unsubscribe(instance: HostInstance, prop: string): void {
  instance.subscribed.get(prop)?.dispose();
  instance.subscribed.delete(prop);
}

function applyProps(instance: HostInstance, previous: HostProps | null, next: HostProps): void {
  instance.props = next;
  if (previous) {
    for (const prop of Object.keys(previous)) {
      if (RESERVED.has(prop) || prop in next) continue;
      if (isEventProp(prop)) unsubscribe(instance, prop);
      else resetProp(instance, prop);
    }
  }
  for (const [prop, value] of Object.entries(next)) {
    if (RESERVED.has(prop)) {
      if (prop === "children" && instance.spec.textProp && !instance.spec.container)
        textChildren(instance, value);
      continue;
    }
    if (isEventProp(prop)) {
      if (value === undefined) unsubscribe(instance, prop);
      else subscribe(instance, prop);
      continue;
    }
    if (previous && Object.is(previous[prop], value)) continue;
    if (value === undefined) resetProp(instance, prop);
    else callSetter(instance, prop, value);
  }
}

function textChildren(instance: HostInstance, children: unknown): void {
  const prop = instance.spec.textProp;
  if (!prop) return;
  if (children === undefined || children === null) return;
  if (typeof children === "string" || typeof children === "number")
    callSetter(instance, prop, String(children));
}

// ── Committing children ───────────────────────────────────────────────────

const dirty = new Set<Parent>();
const removed = new Set<HostInstance>();

function markDirty(parent: Parent): void {
  dirty.add(parent);
}

function commitChildren(): void {
  for (const parent of dirty) {
    // A portal's widget is someone else's (a list's row, a layout's pane),
    // and it may already have gone, taking its children with it.
    if (parent.widget.lifecycle === "disposed") continue;
    parent.widget.replaceChildren(
      parent.children.map((child) => child.widget).filter((w) => w.lifecycle !== "disposed"),
    );
  }
  dirty.clear();
  for (const instance of removed) instance.widget.dispose();
  removed.clear();
}

function insert(parent: Parent, child: HostInstance, before: HostInstance | null): void {
  const list = parent.children;
  const at = list.indexOf(child);
  if (at >= 0) list.splice(at, 1);
  const index = before ? list.indexOf(before) : -1;
  if (index >= 0) list.splice(index, 0, child);
  else list.push(child);
  removed.delete(child);
  markDirty(parent);
}

function remove(parent: Parent, child: HostInstance): void {
  const at = parent.children.indexOf(child);
  if (at >= 0) parent.children.splice(at, 1);
  removed.add(child);
  markDirty(parent);
}

function requireContainerSpec(parent: Parent): void {
  if ("spec" in parent && !(parent as HostInstance).spec.container)
    throw new Error(`${(parent as HostInstance).spec.name} does not take child elements.`);
}

// ── The reconciler ────────────────────────────────────────────────────────

const TEXT_SPEC: HostSpec = {
  name: "text",
  make: () => new Text().style("inline"),
  container: false,
  textProp: "text",
};

function newInstance(spec: HostSpec, props: HostProps): HostInstance {
  const args = props["args"];
  const instance: HostInstance = {
    widget: spec.make(Array.isArray(args) ? (args as unknown[]) : []),
    spec,
    props,
    children: [],
    subscribed: new Map(),
    defaults: new Map(),
  };
  applyProps(instance, null, props);
  return instance;
}

type Config = HostConfig<string, HostProps, HostContainer, HostInstance, HostInstance, null>;

const config: Config = {
  rendererPackageName: "yore-ui",
  rendererVersion: "0.1.0",
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  isPrimaryRenderer: true,
  noTimeout: -1,
  NotPendingTransition: null,
  HostTransitionContext: createContext<null>(null),

  createInstance: (tag, props) => newInstance(specOf(tag), props),
  createTextInstance: (text) => newInstance(TEXT_SPEC, { children: text }),
  appendInitialChild: (parent, child) => {
    requireContainerSpec(parent);
    parent.children.push(child);
  },
  finalizeInitialChildren: (instance) => {
    if (instance.children.length > 0)
      instance.widget.replaceChildren(instance.children.map((child) => child.widget));
    return false;
  },
  // String children of a text-taking widget are a prop, not text instances.
  shouldSetTextContent: (tag, props) => {
    const spec = specOf(tag);
    const children = props["children"];
    return (
      spec.textProp !== null &&
      !spec.container &&
      (typeof children === "string" || typeof children === "number")
    );
  },
  getRootHostContext: () => null,
  getChildHostContext: () => null,
  getPublicInstance: (instance) => instance.widget,
  prepareForCommit: () => null,
  resetAfterCommit: () => {
    commitChildren();
  },
  preparePortalMount: () => undefined,
  scheduleTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  cancelTimeout: (id) => {
    clearTimeout(id);
  },
  scheduleMicrotask: (fn) => {
    queueMicrotask(fn);
  },
  getCurrentUpdatePriority: () => currentPriority,
  setCurrentUpdatePriority: (priority) => {
    currentPriority = priority;
  },
  resolveUpdatePriority: () =>
    currentPriority === NoEventPriority ? DefaultEventPriority : currentPriority,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: () => undefined,
  requestPostPaintCallback: () => undefined,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: () => undefined,
  suspendInstance: () => undefined,
  waitForCommitToBeReady: () => null,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur: () => undefined,
  afterActiveInstanceBlur: () => undefined,
  prepareScopeUpdate: () => undefined,
  getInstanceFromScope: () => null,
  detachDeletedInstance: () => undefined,
  resetFormInstance: () => undefined,

  appendChild: (parent, child) => {
    requireContainerSpec(parent);
    insert(parent, child, null);
  },
  appendChildToContainer: (root, child) => {
    insert(root, child, null);
  },
  insertBefore: (parent, child, before) => {
    insert(parent, child, before);
  },
  insertInContainerBefore: (root, child, before) => {
    insert(root, child, before);
  },
  removeChild: (parent, child) => {
    remove(parent, child);
  },
  removeChildFromContainer: (root, child) => {
    remove(root, child);
  },
  clearContainer: (root) => {
    for (const child of root.children) removed.add(child);
    root.children = [];
    markDirty(root);
  },
  commitTextUpdate: (text, _old, next) => {
    callSetter(text, "text", next);
  },
  commitUpdate: (instance, _tag, previous, next) => {
    applyProps(instance, previous, next);
  },
  commitMount: () => undefined,
  resetTextContent: () => undefined,
  hideInstance: (instance) => {
    instance.widget.hidden(true);
  },
  unhideInstance: (instance) => {
    instance.widget.hidden(false);
  },
  hideTextInstance: (text) => {
    text.widget.hidden(true);
  },
  unhideTextInstance: (text) => {
    text.widget.hidden(false);
  },
};

let shared: Reconciler<HostContainer> | null = null;

/** The one reconciler (made on first use: an app that never renders React pays nothing). */
function reconciler(): Reconciler<HostContainer> {
  return (shared ??= createReconciler(config));
}

/**
 * A portal: `node` rendered as the children of `widget`, a widget React did
 * not make, inside the tree that renders the portal.
 */
export function createHostPortal(node: ReactNode, widget: Widget, key: string): ReactNode {
  return reconciler().createPortal(node, containerOf(widget), null, key);
}

const propHolders = new WeakMap<Widget, HostInstance>();

const HELD_SPEC: HostSpec = {
  name: "widget",
  make: () => {
    throw new Error("[react-host] a held widget is never made");
  },
  container: false,
  textProp: null,
};

/**
 * Applies host props to a widget React did not make (a list's row): the same
 * rules as an element's props, diffed against the props last applied here.
 */
export function applyWidgetProps(widget: Widget, props: HostProps): void {
  let holder = propHolders.get(widget);
  const first = !holder;
  if (!holder) {
    holder = {
      widget,
      spec: HELD_SPEC,
      props: {},
      children: [],
      subscribed: new Map(),
      defaults: new Map(),
    };
    propHolders.set(widget, holder);
  }
  if (widget.lifecycle === "disposed") return;
  applyProps(holder, first ? null : holder.props, props);
}

/** A React root rendering into one container widget. */
export interface HostRoot {
  /** Renders `node` into the container; the widgets are in place when it returns. */
  render(node: ReactNode): void;
  /** Unmounts the tree: its widgets leave the container and are disposed. */
  unmount(): void;
}

function report(error: unknown): void {
  console.error("[react-host]", error);
}

/** Makes a root that renders into `widget` (its existing children are replaced). */
export function createHostRoot(widget: Widget): HostRoot {
  const container: HostContainer = { kind: "container", widget, children: [] };
  const r = reconciler();
  const root = r.createContainer(
    container,
    ConcurrentRoot,
    null,
    false,
    null,
    "",
    report,
    report,
    report,
    () => undefined,
  );
  const renderSync = (node: ReactNode): void => {
    r.updateContainerSync(node, root, null, null);
    r.flushSyncWork();
  };
  return {
    render: renderSync,
    unmount: () => {
      renderSync(null);
    },
  };
}
