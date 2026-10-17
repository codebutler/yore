// Browser input → the shared `InteractionTracker`. The DOM renderer used to
// get its hover, pressed and focus looks from `:hover`/`:active`/`:focus`
// selectors; now it observes the same events the browser would match them
// from, and resolves the looks with `resolveWidgetStyle` as Skia does.
//
// Capture listeners on the document see every event, shadow roots included:
// `composedPath()` reaches into the open roots window bodies use. Each path
// is mapped to widgets, innermost first; elements that are no widget are
// skipped.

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

function takesText(target: EventTarget | undefined): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

export interface InteractionEvents {
  /** The next focus change was asked for with or without a ring. */
  expectFocus(visible: boolean | undefined): void;
  dispose(): void;
}

export function trackInteractions<K>(
  tracker: InteractionTracker<K>,
  host: InteractionEventHost<K>,
  doc: Document = document,
): InteractionEvents {
  const widgets = (event: Event): { path: K[]; self: boolean } => {
    const nodes = event.composedPath();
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
    [doc, "pointerup", () => report(tracker.release())],
    [doc, "pointercancel", () => report(tracker.release())],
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
    [
      doc,
      "focusin",
      (event) => {
        const { path, self } = widgets(event);
        focusedWidget = self ? (path[0] ?? null) : null;
        const visible = requested;
        requested = undefined;
        const textField = takesText(event.composedPath()[0]);
        report(
          tracker.focus(path, {
            self,
            textField,
            visible: visible === undefined ? undefined : visible || textField,
          }),
        );
      },
    ],
    [
      doc,
      "focusout",
      (event) => {
        if ((event as FocusEvent).relatedTarget !== null) return;
        focusedWidget = null;
        report(tracker.focus([], { self: false, textField: false }));
      },
    ],
  ];
  const view = doc.defaultView;
  const release = () => report(tracker.release());
  for (const [target, type, listener] of listeners)
    target.addEventListener(type, listener, { capture: true });
  view?.addEventListener("blur", release);
  return {
    expectFocus(visible) {
      requested = visible;
    },
    dispose() {
      for (const [target, type, listener] of listeners)
        target.removeEventListener(type, listener, { capture: true });
      view?.removeEventListener("blur", release);
    },
  };
}
