// The accessibility tree of a retained widget scene, renderer-neutral: what
// a screen reader is told about each widget — its role, name, value, states
// and frame — derived from the widget's kind and its SemanticsState, as the
// DOM renderer's elements and ARIA attributes say it to a browser
// (dom-renderer.ts `elementFor` + `applySemantics`). A native host projects
// this tree onto its platform's accessibility API (macOS:
// sdk/platform/native/skia/accessibility-tree.mm); nothing here knows one.
//
// Layout-only widgets (boxes, rows, scroll views, a window's body) are
// transparent: their children take their place, as a browser ignores a
// generic <div>. A control whose name comes from its content (a button, a
// link, a checkbox's caption) is a leaf; its text is its name, not children.
// Hidden and inert subtrees are absent.

import type { SceneNode } from "./retained-scene.ts";
import type { Rect, WidgetId, WidgetKind, WidgetState } from "./types.ts";

/** What an accessible element is. ARIA's vocabulary, closed. */
export type AccessibleRole =
  | "window"
  | "dialog"
  | "button"
  | "link"
  | "checkbox"
  | "radio"
  | "radiogroup"
  | "textbox"
  | "textarea"
  | "slider"
  | "progressbar"
  | "image"
  | "separator"
  | "statictext"
  | "heading"
  | "group"
  | "list"
  | "listitem"
  | "listbox"
  | "option"
  | "tree"
  | "treeitem"
  | "table"
  | "rowgroup"
  | "row"
  | "cell"
  | "columnheader"
  | "grid"
  | "gridcell"
  | "menu"
  | "menuitem"
  | "tab"
  | "tablist"
  | "tabpanel"
  | "toolbar"
  | "navigation"
  | "search"
  | "status"
  | "tooltip";

/** One element of the tree. `frame` (desktop coordinates) is present only
 *  when the source measures frames; a host may ask for one lazily instead. */
export interface AccessibleNode {
  readonly id: WidgetId;
  readonly role: AccessibleRole;
  readonly name: string;
  readonly description?: string;
  /** A field's text (redacted for a password), a slider's or a progress
   *  bar's number as text. */
  readonly value?: string;
  readonly valueMin?: number;
  readonly valueMax?: number;
  /** A heading's level. */
  readonly level?: number;
  readonly frame?: Rect;
  readonly focused?: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly checked?: boolean;
  readonly selected?: boolean;
  readonly expanded?: boolean;
  readonly pressed?: boolean;
  readonly readOnly?: boolean;
  /** A password field: its value is redacted. */
  readonly protected?: boolean;
  /** An editing surface whose focused text the host's text bridge owns. */
  readonly editor?: boolean;
  readonly children: readonly AccessibleNode[];
}

/** What the tree is built from: one root's scene, frames and focus. */
export interface AccessibleSource {
  readonly rootId: WidgetId;
  get(id: WidgetId): SceneNode | null;
  /** Measures a widget's frame; leave it out to build the tree without. */
  frame?(id: WidgetId): Rect | null;
  readonly focus: WidgetId | null;
}

const LAYOUT_KINDS: ReadonlySet<WidgetKind> = new Set([
  "box",
  "row",
  "column",
  "grid",
  "stack",
  "scroll-view",
  "window-body",
  "window-titlebar",
  "window-title",
  "window-title-label",
  "window-resize",
  "badge",
  "surface",
  "popover",
  "icon",
]);

const EDITOR_KINDS: ReadonlySet<WidgetKind> = new Set([
  "text-field",
  "text-area",
  "rich-text-editor",
  "code-editor",
  "terminal-surface",
]);

const SURFACE_KINDS: ReadonlySet<WidgetKind> = new Set([
  "canvas",
  "vector-canvas",
  "engine-surface",
  "pdf-page",
  "media-player",
  "web-view",
]);

/** Roles whose name is their content's text, exposed as leaves. */
const NAMED_BY_CONTENT: ReadonlySet<AccessibleRole> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "tab",
  "menuitem",
  "option",
  "heading",
  "statictext",
  "columnheader",
]);

/** Roles that never expose children. */
const LEAF_ROLES: ReadonlySet<AccessibleRole> = new Set([
  ...NAMED_BY_CONTENT,
  "textbox",
  "textarea",
  "slider",
  "progressbar",
  "image",
  "separator",
]);

const WINDOW_CONTROLS: Partial<Record<WidgetKind, string>> = {
  "window-close": "Close",
  "window-minimize": "Minimize",
  "window-maximize": "Zoom",
  "window-collapse": "Collapse",
};

/** The role a widget plays, or null when it is transparent layout. */
export function accessibleRole(kind: WidgetKind, state: WidgetState): AccessibleRole | null {
  const explicit = state.semantics.role;
  if (explicit) return explicit === "textbox" && kind !== "text-field" ? "textarea" : explicit;
  if (WINDOW_CONTROLS[kind]) return "button";
  switch (kind) {
    case "application-window":
      return "window";
    case "button":
      return "button";
    case "link":
      return "link";
    case "checkbox":
      return "checkbox";
    case "radio":
      return "radio";
    case "text-field":
      return "textbox";
    case "text-area":
    case "rich-text-editor":
    case "code-editor":
    case "terminal-surface":
      return "textarea";
    case "slider":
      return "slider";
    case "progress":
      return "progressbar";
    case "image":
      return "image";
    case "separator":
      return "separator";
    case "list":
      return "list";
    case "tree":
      return "tree";
    case "text":
      return state.content.headingLevel ? "heading" : "statictext";
    default:
      if (SURFACE_KINDS.has(kind)) return state.semantics.label ? "group" : null;
      if (LAYOUT_KINDS.has(kind)) return state.semantics.label ? "group" : null;
      return null;
  }
}

function ownText(state: WidgetState): string {
  return state.content.styledText?.text ?? state.content.text ?? "";
}

/** The text a subtree shows, read in order, for names from content. */
function contentText(source: AccessibleSource, id: WidgetId): string {
  const node = source.get(id);
  if (!node || node.state.semantics.hidden) return "";
  const own =
    node.state.semantics.label ?? (ownText(node.state) || node.state.content.imageAlt || "");
  if (own) return own;
  return node.children
    .map((child) => contentText(source, child))
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A window's title: its label, or its titlebar's title text. */
function windowTitle(source: AccessibleSource, id: WidgetId): string {
  const node = source.get(id);
  if (!node) return "";
  if (node.state.content.windowTitleLabel !== undefined) return node.state.content.windowTitleLabel;
  for (const child of node.children) {
    const title = windowTitle(source, child);
    if (title) return title;
  }
  return "";
}

function numberText(value: number | undefined): string | undefined {
  return value === undefined || !Number.isFinite(value) ? undefined : String(value);
}

function describe(
  source: AccessibleSource,
  node: SceneNode,
  role: AccessibleRole,
  children: readonly AccessibleNode[],
): AccessibleNode {
  const { semantics, control, content } = node.state;
  const name =
    WINDOW_CONTROLS[node.kind] && !semantics.label
      ? WINDOW_CONTROLS[node.kind]!
      : role === "window" || role === "dialog"
        ? (semantics.label ?? windowTitle(source, node.id))
        : (semantics.label ??
          (NAMED_BY_CONTENT.has(role)
            ? contentText(source, node.id)
            : (content.imageAlt ??
              (role === "textbox" || role === "textarea" ? (control.placeholder ?? "") : ""))));
  const protectedText = control.inputType === "password";
  let value: string | undefined;
  if (role === "textbox" || role === "textarea") {
    const text = control.value;
    value = text === undefined ? undefined : protectedText ? "•".repeat(text.length) : text;
  } else if (role === "slider" || role === "progressbar") {
    value =
      semantics.valueText ??
      numberText(semantics.valueNow) ??
      (role === "progressbar" && control.progress !== undefined
        ? numberText(control.progress ?? undefined)
        : control.value);
  }
  const frame = source.frame?.(node.id) ?? null;
  const disabled = semantics.disabled === true || control.enabled === false;
  const checked = semantics.checked ?? control.checked;
  const selected = semantics.selected ?? control.selected;
  return {
    id: node.id,
    role,
    name: name.replace(/\s+/g, " ").trim(),
    ...(semantics.busy !== undefined ? { busy: semantics.busy } : {}),
    ...(semantics.description ? { description: semantics.description } : {}),
    ...(value !== undefined ? { value } : {}),
    ...((semantics.valueMin ?? control.min) !== undefined
      ? { valueMin: (semantics.valueMin ?? control.min)! }
      : {}),
    ...((semantics.valueMax ?? control.max) !== undefined
      ? { valueMax: (semantics.valueMax ?? control.max)! }
      : {}),
    ...(content.headingLevel ? { level: content.headingLevel } : {}),
    ...(frame
      ? {
          frame: {
            left: frame.left,
            top: frame.top,
            width: frame.width,
            height: frame.height,
            right: frame.left + frame.width,
            bottom: frame.top + frame.height,
          },
        }
      : {}),
    ...(source.focus === node.id ? { focused: true } : {}),
    ...(disabled ? { disabled: true } : {}),
    ...(checked !== undefined ? { checked } : {}),
    ...(selected !== undefined ? { selected } : {}),
    ...(semantics.expanded !== undefined ? { expanded: semantics.expanded } : {}),
    ...(semantics.pressed !== undefined ? { pressed: semantics.pressed } : {}),
    ...(control.readOnly ? { readOnly: true } : {}),
    ...(protectedText ? { protected: true } : {}),
    ...(EDITOR_KINDS.has(node.kind) ? { editor: true } : {}),
    children,
  };
}

/** The accessible elements a widget contributes: itself, or (when it is
 *  transparent layout) its children's. */
function collect(source: AccessibleSource, id: WidgetId): AccessibleNode[] {
  const node = source.get(id);
  if (!node) return [];
  const { semantics } = node.state;
  if (semantics.hidden || semantics.inert) return [];
  const role = accessibleRole(node.kind, node.state);
  if (role === "statictext" && !ownText(node.state).trim() && !semantics.label)
    return node.children.flatMap((child) => collect(source, child));
  const children =
    role && LEAF_ROLES.has(role) ? [] : node.children.flatMap((child) => collect(source, child));
  if (!role) return children;
  return [describe(source, node, role, children)];
}

/** The accessibility tree of one root (a window or a desktop surface). */
export function accessibleTree(source: AccessibleSource): readonly AccessibleNode[] {
  return collect(source, source.rootId);
}
