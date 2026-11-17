// Browser input → the shared `InteractionTracker`. The DOM renderer used to
// get its hover, pressed and focus looks from `:hover`/`:active`/`:focus`
// selectors; now it observes the same events the browser would match them
// from, and resolves the looks with `resolveWidgetStyle` as Skia does.
//
// Capture listeners on the document see most events, shadow roots included:
// `composedPath()` reaches into the open roots window bodies use. Not all:
// an event with a `relatedTarget` that sits in the same shadow root is clipped
// at that root (see `fullPath`), so a focus move between two elements of a
// window body is invisible to the document. `watchRoot` listens for focus
// inside each such root as well (hover is recovered by the pointermove
// re-read below). Each path is mapped to widgets, innermost first; elements
// that are no widget are skipped.

import { type InteractionTracker } from "../interaction-tracker.ts";

export interface InteractionEventHost<K> {
  /** The widget an element realizes, if any. */
  widget(element: EventTarget): K | undefined;
  /** The press target along a path (innermost first), if any. */
  pressTarget(path: readonly K[]): K | null;
  /** Whether Space held down on this focused widget presses it. */
  spacePresses(widget: K): boolean;
  /** These widgets' observations changed. */
  changed(widgets: ReadonlySet<K>): void;
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);
const TEXT_INPUT_TYPES = new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

/** The event's composed path, continued past a shadow root it was clipped
 *  at. Chromium (and the DOM spec) end the path of an event that carries a
 *  `relatedTarget` at the shadow root the target shares with it: a focus move
 *  between two elements of one window body never reaches the document (the
 *  same clipping hits a `pointerover` between two of its widgets; hover is
 *  recovered by the pointermove re-read, only focus gets a listener in the
 *  root, `watchRoot`). The ancestors still
 *  matter to the tracker (`focusWithin` of the window, hover of its frame),
 *  so the path is walked on through the hosts. */
function fullPath(event: Event): EventTarget[] {
  const nodes = [...event.composedPath()];
  const last = nodes[nodes.length - 1];
  let node: Node | null = last instanceof ShadowRoot ? last : null;
  if (node) nodes.pop();
  while (node) {
    nodes.push(node);
    node =
      node instanceof ShadowRoot ? node.host : ((node as Element).assignedSlot ?? node.parentNode);
  }
  return nodes;
}

function takesText(target: EventTarget | undefined): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

// `localStorage["yore.dom.focusDebug"] = "1"` → `[dom-focus]` lines for every
// focus event the tracker hears and what it made of it.
let focusDebugFlag: boolean | null = null;
export function focusDebug(): boolean {
  if (focusDebugFlag === null) {
    try {
      focusDebugFlag = localStorage.getItem("yore.dom.focusDebug") === "1";
    } catch {
      focusDebugFlag = false;
    }
  }
  return focusDebugFlag;
}

function describe(node: EventTarget | null | undefined): string {
  // Preserve native EventTarget diagnostic coercion for Window, Document, and shadow roots.
  // oxlint-disable-next-line typescript/no-base-to-string
  if (!(node instanceof Element)) return String(node);
  return `${node.tagName.toLowerCase()}${node.textContent ? `"${node.textContent.slice(0, 8)}"` : ""}`;
}

export interface InteractionEvents {
  /** The next focus change was asked for with or without a ring. */
  expectFocus(visible: boolean | undefined): void;
  /** Hear focus moves inside a shadow root: the document never sees a move
   *  between two of its elements (see `fullPath`). Returns the stop. */
  watchRoot(root: EventTarget): () => void;
  /** A key went down, wherever it was handled (the toolkit's keyboard
   *  router takes most keys before the document hears them): keyboard
   *  cues show from now on. */
  keyboardUsed(): void;
  dispose(): void;
}

export function trackInteractions<K>(
  tracker: InteractionTracker<K>,
  host: InteractionEventHost<K>,
  doc: Document = document,
): InteractionEvents {
  const widgets = (event: Event): { path: K[]; self: boolean } => {
    const nodes = fullPath(event);
    const path: K[] = [];
    let self = false;
    nodes.forEach((node, index) => {
      const widget = host.widget(node);
      if (widget === undefined || path[path.length - 1] === widget) return;
      // The first widget has focus itself when the event's target is its
      // element, or lies in its shadow root (a host matches `:focus` then).
      if (path.length === 0) self = index === 0 || nodes[index - 1] instanceof ShadowRoot;
      path.push(widget);
    });
    return { path, self };
  };
  const report = (changed: ReadonlySet<K>) => {
    if (changed.size) host.changed(changed);
  };
  let hoverTarget: EventTarget | null = null;
  const hoverAt = (event: Event) => {
    hoverTarget = event.composedPath()[0] ?? null;
    report(tracker.hover(widgets(event).path));
  };
  let focusedWidget: K | null = null;
  let requested: boolean | undefined;
  // A focus event is heard at the document and at the root it happened in;
  // the first to see it counts.
  const heard = new WeakSet<Event>();
  function onFocusIn(event: Event): void {
    if (heard.has(event)) return;
    heard.add(event);
    const { path, self } = widgets(event);
    focusedWidget = self ? (path[0] ?? null) : null;
    const visible = requested;
    requested = undefined;
    const textField = takesText(event.composedPath()[0]);
    const changed = tracker.focus(path, {
      self,
      textField,
      visible: visible === undefined ? undefined : visible || textField,
    });
    if (focusDebug())
      console.debug(
        "[dom-focus] focusin",
        describe(event.composedPath()[0]),
        `widgets=${String(path.length)} self=${String(self)} requested=${String(visible)} changed=${String(changed.size)}`,
      );
    report(changed);
  }
  function onFocusOut(event: Event): void {
    if (heard.has(event)) return;
    heard.add(event);
    const related = (event as FocusEvent).relatedTarget;
    if (focusDebug())
      console.debug(
        "[dom-focus] focusout",
        describe(event.composedPath()[0]),
        `related=${describe(related)} ${related === null ? "clears" : "skipped"}`,
      );
    if (related !== null) return;
    focusedWidget = null;
    report(tracker.focus([], { self: false, textField: false }));
  }
  const listeners: Array<[EventTarget, string, (event: Event) => void]> = [
    [doc, "pointerover", hoverAt],
    // Chromium sends no boundary events after the element under the pointer
    // is replaced (a view switch re-rendering the button just clicked), while
    // `:hover` follows. A move onto a new target re-reads the path.
    [
      doc,
      "pointermove",
      (event) => {
        if (event.composedPath()[0] !== hoverTarget) hoverAt(event);
      },
    ],
    [
      doc,
      "pointerout",
      (event) => {
        if ((event as PointerEvent).relatedTarget !== null) return;
        hoverTarget = null;
        report(tracker.hover([]));
      },
    ],
    [
      doc,
      "pointerdown",
      (event) => {
        if ((event as PointerEvent).button !== 0) return;
        report(tracker.press(host.pressTarget(widgets(event).path)));
      },
    ],
    [
      doc,
      "pointerup",
      () => {
        report(tracker.release());
      },
    ],
    [
      doc,
      "pointercancel",
      () => {
        report(tracker.release());
      },
    ],
    [
      doc,
      "keydown",
      (event) => {
        const key = event as KeyboardEvent;
        if (MODIFIER_KEYS.has(key.key) || key.ctrlKey || key.metaKey || key.altKey) return;
        const space =
          key.key === " " && focusedWidget !== null && host.spacePresses(focusedWidget)
            ? focusedWidget
            : null;
        report(tracker.key(space));
      },
    ],
    [
      doc,
      "keyup",
      (event) => {
        if ((event as KeyboardEvent).key === " ") report(tracker.release());
      },
    ],
    [doc, "focusin", onFocusIn],
    [doc, "focusout", onFocusOut],
  ];
  const view = doc.defaultView;
  const release = () => {
    report(tracker.release());
  };
  for (const [target, type, listener] of listeners)
    target.addEventListener(type, listener, { capture: true });
  view?.addEventListener("blur", release);
  return {
    expectFocus(visible) {
      requested = visible;
    },
    keyboardUsed() {
      report(tracker.key(null));
    },
    watchRoot(root) {
      root.addEventListener("focusin", onFocusIn, { capture: true });
      root.addEventListener("focusout", onFocusOut, { capture: true });
      return () => {
        root.removeEventListener("focusin", onFocusIn, { capture: true });
        root.removeEventListener("focusout", onFocusOut, { capture: true });
      };
    },
    dispose() {
      for (const [target, type, listener] of listeners)
        target.removeEventListener(type, listener, { capture: true });
      view?.removeEventListener("blur", release);
    },
  };
}
