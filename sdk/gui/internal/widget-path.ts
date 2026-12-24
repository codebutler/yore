// What a widget is, in the toolkit's own words: its class and label, and the
// classes and labels it is inside. For a person who points at something and
// for whoever then has to find it in the code.
//
// It reads the widgets, never what a renderer made of them, so it says the
// same on every renderer. What a user typed is never read: a field is named
// by its label or its placeholder.

import type { Rect, WidgetKind } from "../../platform/renderer/types.ts";
import type { WidgetId } from "../../platform/renderer/widget-id-contract.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

export interface WidgetStep {
  /** The widget's class ("Button"), or its kind ("button") where only that is known. */
  readonly type: string;
  /** What it says or is called. */
  readonly label?: string;
  /** Which of its kind among its siblings, from 1; absent when it is the only one. */
  readonly nth?: number;
}

const LABEL_LIMIT = 60;
/** How far into a control its words may be (a button's Box's Text). */
const LABEL_DEPTH = 4;

const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > LABEL_LIMIT ? `${line.slice(0, LABEL_LIMIT - 1)}…` : line;
};

/** Whether the widget holds a secret: its value, and whatever is inside it. */
export function isSecretWidget(node: WidgetNode): boolean {
  const { control } = widgetKernel(node).state;
  return control.secret === true || control.inputType === "password";
}

const TYPED: ReadonlySet<WidgetKind> = new Set([
  "text-field",
  "text-area",
  "code-editor",
  "rich-text-editor",
] as const);

function ownWords(node: WidgetNode): string {
  const { semantics, content, control } = widgetKernel(node).state;
  if (semantics.label) return semantics.label;
  if (TYPED.has(node.kind)) return control.placeholder ?? "";
  return content.windowTitleLabel ?? content.text ?? "";
}

/** The first words inside `node`, a few levels down. */
function wordsInside(node: WidgetNode, depth = LABEL_DEPTH): string {
  if (isSecretWidget(node)) return "";
  const own = ownWords(node);
  if (own.trim() || depth === 0) return own;
  for (const child of node.childNodes) {
    if (widgetKernel(child).state.layout.hidden) continue;
    const words = wordsInside(child, depth - 1);
    if (words.trim()) return words;
  }
  return "";
}

/** Controls that are one thing to a user, with their words inside. */
const CONTROL_KINDS: ReadonlySet<WidgetKind> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
] as const);
const CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "link",
  "menuitem",
  "option",
  "radio",
  "slider",
  "tab",
]);

function isControl(node: WidgetNode): boolean {
  const { role } = widgetKernel(node).state.semantics;
  return CONTROL_KINDS.has(node.kind) || (role !== undefined && CONTROL_ROLES.has(role));
}

const isFrame = (node: WidgetNode | null): boolean => node?.kind === "application-window";

/** What a window's titlebar says. */
function titleIn(frame: WidgetNode): string {
  const { windowTitleLabel } = widgetKernel(frame).state.content;
  if (windowTitleLabel) return windowTitleLabel;
  for (const child of frame.childNodes) {
    const title = child.kind === "window-body" ? "" : titleIn(child);
    if (title) return title;
  }
  return "";
}

function className(node: WidgetNode): string {
  if (isFrame(node)) return "Window";
  const name = node.constructor.name;
  // Main's stand-in for a worker app's widget has no class of its own.
  return !name || name === "ShadowNode" ? node.kind : name;
}

function stepOf(node: WidgetNode, words: string): WidgetStep {
  const type = className(node);
  const alike = node.parent?.childNodes.filter((sibling) => className(sibling) === type) ?? [];
  const label = oneLine(words);
  return {
    type,
    ...(label ? { label } : {}),
    ...(alike.length > 1 ? { nth: alike.indexOf(node) + 1 } : {}),
  };
}

/** From the root `node` is in down to `node`. Only `node` itself is named by
 *  the words inside it; a container is named when it carries a name. */
export function widgetSteps(node: WidgetNode): readonly WidgetStep[] {
  const steps: WidgetStep[] = [];
  let secret = false;
  for (let at: WidgetNode | null = node; at; at = at.parent) if (isSecretWidget(at)) secret = true;
  for (let at: WidgetNode | null = node; at; at = at.parent) {
    if (isFrame(at)) {
      steps.unshift(stepOf(at, titleIn(at)));
      continue;
    }
    // A window's frame and its content are one window to whoever reads this.
    if (at.kind === "window-body" && isFrame(at.parent)) continue;
    const words =
      secret && at === node ? ownWords(at) : at === node ? wordsInside(at) : ownWords(at);
    steps.unshift(stepOf(at, words));
  }
  return steps;
}

/** `Window "Notes" > Toolbar > Button[2] "Bold"`. */
export function widgetPathText(steps: readonly WidgetStep[]): string {
  return steps
    .map(
      ({ type, label, nth }) =>
        type + (nth === undefined ? "" : `[${String(nth)}]`) + (label ? ` "${label}"` : ""),
    )
    .join(" > ");
}

/** `findLast`, which the toolkit's library target does not have. */
function lastOf<T>(items: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item !== undefined && test(item)) return item;
  }
  return undefined;
}

// ── Pointing ─────────────────────────────────────────────────────────────

const contains = (rect: Rect, x: number, y: number): boolean =>
  x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

const covers = (outer: Rect, inner: Omit<Rect, "right" | "bottom">): boolean =>
  outer.left <= inner.left &&
  outer.top <= inner.top &&
  outer.right >= inner.left + inner.width &&
  outer.bottom >= inner.top + inner.height;

/** Turned off, or left out of pointing by its owner: a renderer's hit test
 *  passes through it, a person pointing at it does not. */
function passedOver(node: WidgetNode): boolean {
  const { semantics, control, layout } = widgetKernel(node).state;
  return (
    layout.hidden !== true &&
    (semantics.inert === true || semantics.disabled === true || control.enabled === false)
  );
}

/** The widgets at a point, from `root` inward. `ids` is what the renderer's
 *  hit test says; a turned-off control under the point is found besides. */
export function widgetsOnPath(
  root: WidgetNode,
  ids: readonly WidgetId[],
  x: number,
  y: number,
): readonly WidgetNode[] {
  const path = [root];
  for (const id of ids.slice(1)) {
    const next = path[path.length - 1]?.childNodes.find((child) => child.id === id);
    if (!next) break;
    path.push(next);
  }
  let off = false;
  for (;;) {
    const node = path[path.length - 1];
    const next = lastOf(
      node?.childNodes ?? [],
      (child) => (off || passedOver(child)) && contains(child.measure(), x, y),
    );
    if (!next) return path;
    off = true;
    path.push(next);
  }
}

/** The one a person means by pointing there: the control the point is in, or
 *  else the innermost widget. */
export function pointedWidget(path: readonly WidgetNode[]): WidgetNode | null {
  return lastOf(path, isControl) ?? path[path.length - 1] ?? null;
}

/** The innermost widget on `path` that holds all of `area`. */
export function widgetAround(
  path: readonly WidgetNode[],
  area: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
): WidgetNode | null {
  return lastOf(path, (node) => covers(node.measure(), area)) ?? path[0] ?? null;
}

/** Where the secrets inside `roots` are on the screen now. */
export function secretRects(roots: readonly WidgetNode[]): readonly Rect[] {
  const found: Rect[] = [];
  const look = (node: WidgetNode): void => {
    if (widgetKernel(node).state.layout.hidden) return;
    if (isSecretWidget(node)) {
      const rect = node.measure();
      if (rect.width > 0 && rect.height > 0) found.push(rect);
      return;
    }
    for (const child of node.childNodes) look(child);
  };
  for (const root of roots) look(root);
  return found;
}

// ── Widgets that live elsewhere ──────────────────────────────────────────

/** Answers for a widget whose real one is in another realm (an app's worker,
 *  one day an app's process); null when it is not this source's. */
export type WidgetSource = (id: WidgetId) => Promise<readonly WidgetStep[] | null> | null;

const sources = new Set<WidgetSource>();

export function registerWidgetSource(source: WidgetSource): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

/** How long a busy app may take to say what a widget is. */
const ANSWER_MS = 1000;

/** `widgetSteps`, asked of the app itself where the widget is only a stand-in.
 *  An app that is gone or too busy leaves the stand-in's own answer. */
export async function describeWidget(node: WidgetNode): Promise<readonly WidgetStep[]> {
  const here = widgetSteps(node);
  for (const source of sources) {
    const asked = source(node.id);
    if (!asked) continue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, ANSWER_MS);
    });
    const steps = await Promise.race([asked.catch(() => null), late]);
    clearTimeout(timer);
    return steps?.length ? steps : here;
  }
  return here;
}
