// The Cyber FX panel build — shared policy. When a window arrives with the
// interlaced look, its frame lands as an empty panel and then each control
// inside flickers on by itself in reading order. This module decides WHICH
// widgets are those controls and in WHAT ORDER they come on, from the
// retained widget tree: kinds and semantic roles, never which app owns the
// window, never a renderer's elements. The renderers only realize the result
// (`PanelBuild` in window-effects-contract.ts): the DOM renderer on its
// elements, the Skia renderer on its scene nodes.

import type { WidgetId, WidgetNode } from "../widget-kernel.ts";
import type { Rect, SemanticsState, WidgetKind } from "../../platform/renderer/types.ts";
import type {
  PanelBuild,
  PanelBuildStep,
} from "../../platform/renderer/window-effects-contract.ts";
import { flickerSchedule } from "../../platform/renderer/flicker-schedule.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

/** Never walk more than this many controls — a huge document still arrives. */
export const PANEL_BUILD_MAX_UNITS = 600;

/** Kinds that only arrange others: the build looks inside them. */
const CONTAINER_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "box",
  "row",
  "column",
  "grid",
  "stack",
  "scroll-view",
  "list",
  "tree",
  "window-body",
]);

/** Kinds that are never part of a window's panel (frame chrome, floaters). */
const SKIPPED_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "application-window",
  "surface",
  "popover",
  "window-close",
  "window-minimize",
  "window-maximize",
  "window-collapse",
  "window-resize",
  "window-titlebar",
  "window-title",
  "window-title-label",
]);

/** Roles that make a container one control: a row, an item, a button box. */
type Role = NonNullable<SemanticsState["role"]>;
const UNIT_ROLES: ReadonlySet<Role> = new Set<Role>([
  "button",
  "checkbox",
  "radio",
  "slider",
  "textbox",
  "option",
  "treeitem",
  "row",
  "listitem",
  "tab",
  "menuitem",
  "link",
  "progressbar",
  "heading",
]);

/** The parts of a widget the selection reads (a WidgetNode, or a test double). */
export interface PanelBuildNode {
  readonly id: WidgetId;
  readonly kind: WidgetKind;
  readonly role: Role | undefined;
  /** Not shown: hidden, invisible, inert, or semantically hidden. */
  readonly hidden: boolean;
  readonly children: readonly PanelBuildNode[];
}

/**
 * The outermost controls under `root`, in tree order. A leaf kind (text,
 * button, image, field, editor…) or a container with a control's role is one
 * control — a button flickers as one unit with its icon and label — and so
 * is an empty container (a painted box with nothing inside). Hidden subtrees
 * and frame chrome are left out.
 */
export function collectPanelUnits(root: PanelBuildNode, limit = PANEL_BUILD_MAX_UNITS): WidgetId[] {
  const units: WidgetId[] = [];
  const visit = (node: PanelBuildNode) => {
    for (const child of node.children) {
      if (units.length >= limit) return;
      if (child.hidden || SKIPPED_KINDS.has(child.kind)) continue;
      const container = CONTAINER_KINDS.has(child.kind);
      if (
        !container ||
        (child.role !== undefined && UNIT_ROLES.has(child.role)) ||
        !child.children.length
      ) {
        units.push(child.id);
        continue;
      }
      visit(child);
    }
  };
  visit(root);
  return units;
}

/**
 * Reading-order steps for the units that show: laid out with a size, and
 * inside the window's content box (a control scrolled away would never
 * finish its flicker, so it is left to appear). `rectOf` answers null for a
 * unit it cannot measure.
 */
export function panelBuildSteps(
  units: readonly WidgetId[],
  bounds: Rect,
  rectOf: (id: WidgetId) => Rect | null,
): PanelBuildStep[] {
  const shown: { id: WidgetId; rect: Rect }[] = [];
  for (const id of units) {
    const rect = rectOf(id);
    if (
      rect &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > bounds.left &&
      rect.left < bounds.right &&
      rect.bottom > bounds.top &&
      rect.top < bounds.bottom
    )
      shown.push({ id, rect });
  }
  return flickerSchedule(shown.map((entry) => entry.rect)).map((slot) => ({
    id: shown[slot.index]!.id,
    delay: slot.delay,
    animate: slot.animate,
  }));
}

function view(node: WidgetNode): PanelBuildNode {
  const { layout, paint, semantics } = widgetKernel(node).state;
  return {
    id: node.id,
    kind: node.kind,
    role: semantics.role,
    hidden:
      layout.hidden === true ||
      paint.visibility === "hidden" ||
      semantics.hidden === true ||
      semantics.inert === true,
    get children() {
      return node.childNodes.map(view);
    },
  };
}

function measure(node: WidgetNode): Rect | null {
  if (node.lifecycle !== "mounted") return null;
  try {
    return node.measure();
  } catch {
    return null;
  }
}

/**
 * The panel build for a window's content root (the semantic Window), read
 * live from its retained tree each time the renderer asks.
 */
export function panelBuildFor(content: WidgetNode): PanelBuild {
  const byId = (): Map<WidgetId, WidgetNode> => {
    const found = new Map<WidgetId, WidgetNode>();
    const walk = (node: WidgetNode) => {
      found.set(node.id, node);
      for (const child of node.childNodes) walk(child);
    };
    walk(content);
    return found;
  };
  const units = () => (content.lifecycle === "mounted" ? collectPanelUnits(view(content)) : []);
  return {
    units,
    steps: () => {
      const bounds = measure(content);
      if (!bounds) return [];
      const nodes = byId();
      return panelBuildSteps(units(), bounds, (id) => {
        const node = nodes.get(id);
        return node ? measure(node) : null;
      });
    },
  };
}
