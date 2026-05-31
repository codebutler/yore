// Tree — pc-ui widget that stamps the OS hierarchical-tree chrome
// (twist arrows + nested rows + selection highlight). Absorbed from
// the former <cb-tree> custom element + css/cb-tree.css pair: the
// shadow-rooted self-styled component is gone; the row chrome is built
// from plain <div>s + a single tree.css stylesheet registered via the
// shared sheet bundle (so every app's shadow root adopts it).
//
// Public surface:
//
//   Tree({
//     variant?: "default" | "compact",       // compact = denser rows
//     nodes?: Array<TreeNode>,               // initial nodes
//     expanded?: Set<string>|Array<string>,  // initial expansion set
//     value?: string|null,                   // initial selection
//     dnd?: boolean,                         // opt in drag-to-move
//     onSelect?: ({id, node, kind}) => void,
//     onToggle?: ({id, node, expanded}) => void,
//     onContext?: ({id, node, kind, x, y}) => void,
//     onMove?: ({sourceId, targetId}) => void,
//     className?: string,                    // extra class on the host
//     hidden?: any,
//     ref?: (el) => void,                    // gets the root <div>
//   })
//
// TreeNode shape:
//   { id: string, label: string, count?: number,
//     children?: Array<TreeNode>,            // presence => branch
//     icon?: string,                         // px-icon name (e.g. "px-folder")
//     title?: string }                       // optional row tooltip
//
// Behavior — matches Finder / Internals-registry conventions, identical
// to the legacy <cb-tree>:
//   - Clicking a branch's twist (chevron) toggles expand/collapse.
//   - Clicking elsewhere on a branch row SELECTS it AND auto-expands.
//   - Clicking a leaf row selects it.
//   - Selection fires onSelect AND updates the internal `value` signal
//     so the row highlight tracks without the consumer needing to
//     re-feed value.
//   - Toggle fires onToggle AND updates the internal `expanded` signal.
//
// IMPERATIVE API on the returned <div>:
//   el.setNodes(arr)    el.setExpanded(setOrArr)    el.setValue(idOrNull)
//   el.expand(id)       el.collapse(id)             el.find(id)
//   el.nodes (get/set)  el.expanded (get/set)       el.value (get/set)
//
// The get/set accessors keep the legacy `treeEl.nodes = …` write shape
// alive during the absorption window; new code should call the
// explicit setters.

import { createSignal } from "solid-js";
import { Box } from "../../pc-ui/primitives.js";
import { h } from "../renderer.js";
import { resolveIconUrl } from "../../pc-ui-recipes/icon.js";

// The tree row-chrome CSS lives at `js/lib/pc-ui-styles/tree.css` and is
// adopted into every app's shadow root via `appBaseSheets()` (see
// `js/app-styles.js`). The widget's DOM uses pcui-tree* class names
// matching the rules in that sheet — selection/hover/drop-target tints,
// indentation steps, mask-icon twist + node icons.

// Per-depth indent step. Apps can override --cb-tree-indent on the host.
const INDENT_BASE_PX = 4;
const INDENT_VAR = "var(--cb-tree-indent, 12px)";

// ── Helpers ─────────────────────────────────────────────────────────

function findNode(id, nodes) {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (Array.isArray(n.children)) {
      const hit = findNode(id, n.children);
      if (hit) return hit;
    }
  }
  return null;
}

function normalizeExpanded(v) {
  if (v instanceof Set) return new Set(v);
  if (Array.isArray(v)) return new Set(v);
  return new Set();
}

// Flatten the node tree into a list of {node, depth, isBranch} rows,
// gated by the current expanded set.
function flatten(nodes, expanded) {
  const out = [];
  const walk = (list, depth) => {
    for (const n of list) {
      const isBranch = Array.isArray(n.children);
      out.push({ node: n, depth, isBranch });
      if (isBranch && expanded.has(n.id)) walk(n.children, depth + 1);
    }
  };
  walk(nodes || [], 0);
  return out;
}

// ── Widget ──────────────────────────────────────────────────────────

/**
 * @param {{
 *   variant?: "default" | "compact",
 *   nodes?: Array<any>,
 *   expanded?: Set<string>|Array<string>,
 *   value?: string|null,
 *   dnd?: boolean,
 *   onSelect?: (detail: {id: string, node: any, kind: string}) => void,
 *   onToggle?: (detail: {id: string, node: any, expanded: boolean}) => void,
 *   onContext?: (detail: {id: string|null, node: any|null, kind: string, x: number, y: number}) => void,
 *   onMove?: (detail: {sourceId: string, targetId: string|null}) => void,
 *   className?: any,
 *   hidden?: any,
 *   ref?: (el: HTMLElement) => void,
 *   style?: Record<string, any>,
 * }} props
 */
export function Tree(props) {
  const {
    variant = "default",
    nodes: initialNodes,
    expanded: initialExpanded,
    value: initialValue,
    dnd = false,
    onSelect,
    onToggle,
    onContext,
    onMove,
    className,
    hidden,
    ref,
    style: callerStyle,
  } = props || {};

  // Widget state. Reactive — the children thunk re-reads them so any
  // signal write reflows the rendered rows.
  const [getNodes, setNodesSig] = createSignal(Array.isArray(initialNodes) ? initialNodes : []);
  const [getExpanded, setExpandedSig] = createSignal(normalizeExpanded(initialExpanded));
  const [getValue, setValueSig] = createSignal(initialValue == null ? null : String(initialValue));

  // Drag state (in-flight source id). Plain mutable — not used in any
  // reactive expression, just read inside event handlers.
  let dragId = null;
  const dndOn = !!dnd;

  // The host element captured by the renderer's ref callback below.
  /** @type {HTMLElement|null} */
  let host = null;

  // ── Row builders ──────────────────────────────────────────────────

  function buildTwist(node, expandedSet) {
    const isOpen = expandedSet.has(node.id);
    const iconName = isOpen ? "px-chevron-down" : "px-chevron-right";
    const url = resolveIconUrl(iconName);
    const maskUrl = url ? `url(${url})` : "none";
    // Mask URL changes per-state (open vs closed); apply imperatively
    // via a ref so the inline style lands directly. The geometry +
    // currentColor fill rules live in tree.css's `.pcui-tree-twist`.
    return Box({
      "data-role": "twist",
      style: { className: "pcui-tree-twist" },
      ref: (el) => {
        el.style.maskImage = maskUrl;
        el.style.webkitMaskImage = maskUrl;
      },
    });
  }

  function buildLeafSpacer() {
    return Box({ style: { className: "pcui-tree-spacer" } });
  }

  function buildIcon(name) {
    const url = resolveIconUrl(name);
    if (!url) return null;
    const maskUrl = `url(${url})`;
    return Box({
      style: { className: "pcui-tree-icon" },
      ref: (el) => {
        el.style.maskImage = maskUrl;
        el.style.webkitMaskImage = maskUrl;
      },
    });
  }

  function buildLabel(node, isBranch) {
    return h(
      "span",
      { class: "pcui-tree-label" + (isBranch ? " is-branch-label" : "") },
      node.label || "",
    );
  }

  function buildCount(node) {
    if (node.count == null) return null;
    return h("span", { class: "pcui-tree-count" }, `(${node.count})`);
  }

  function buildRow({ node, depth, isBranch }, currentValue, expandedSet) {
    const isSelected = node.id === currentValue;
    const rowClass = [
      "pcui-tree-row",
      isBranch ? "is-branch" : "is-leaf",
      isSelected ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");

    // onClick rides inside the style object so writeStyleProp picks it
    // up as an addEventListener('click', ...). Other inline styles
    // (paddingLeft, drag listeners) are applied imperatively via ref —
    // without an active emotion css instance (apps that build trees
    // inside a createEffect rather than the initial render pass), the
    // style-object-channel-to-emotion route silently no-ops.
    const onClickHandler = (e) => {
      e.stopPropagation();
      const target = /** @type {HTMLElement} */ (e.target);
      const onTwist = target?.dataset?.role === "twist";
      if (isBranch && onTwist) {
        toggle(node);
        return;
      }
      // Select. Even when the same node is already selected, emit so
      // consumers can use the event as an "activate" signal.
      setValueSig(node.id);
      onSelect?.({ id: node.id, node, kind: isBranch ? "branch" : "leaf" });
      // Auto-expand a collapsed branch when its body is clicked.
      if (isBranch && !getExpanded().has(node.id)) {
        toggle(node);
      }
    };

    /** @type {Record<string, any>} */
    const rowProps = {
      style: {
        className: rowClass,
        onClick: onClickHandler,
      },
      "data-node-id": node.id,
      role: "treeitem",
      ref: (el) => {
        el.style.paddingLeft = `calc(${INDENT_BASE_PX}px + ${depth} * ${INDENT_VAR})`;
        if (dndOn) {
          el.addEventListener("dragstart", (e) => {
            dragId = node.id;
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", node.id);
            }
          });
          el.addEventListener("dragend", () => {
            dragId = null;
            clearDrop();
          });
        }
      },
    };
    if (node.title) rowProps.title = node.title;
    if (isBranch) rowProps["aria-expanded"] = expandedSet.has(node.id) ? "true" : "false";
    if (dndOn) rowProps.draggable = "true";

    const children = [];
    children.push(isBranch ? buildTwist(node, expandedSet) : buildLeafSpacer());
    if (node.icon) {
      const ico = buildIcon(node.icon);
      if (ico) children.push(ico);
    }
    children.push(buildLabel(node, isBranch));
    const c = buildCount(node);
    if (c) children.push(c);

    return Box(rowProps, ...children);
  }

  // ── Toggle helper (mirrors the click handler's "toggle this branch") ──

  function toggle(node) {
    const exp = new Set(getExpanded());
    const willExpand = !exp.has(node.id);
    if (willExpand) exp.add(node.id);
    else exp.delete(node.id);
    setExpandedSig(exp);
    onToggle?.({ id: node.id, node, expanded: willExpand });
  }

  // ── Drag-and-drop helpers (only active when dnd === true) ─────────

  // The folder a drop would land in, given the row under the cursor (or
  // null): a branch id, null for the root background, or undefined when
  // invalid (onto a leaf, or onto the dragged node itself / subtree).
  function dropTarget(rowEl) {
    if (!rowEl) return null;
    const id = /** @type {string} */ (rowEl.dataset.nodeId);
    const node = findNode(id, getNodes());
    if (!node || !Array.isArray(node.children)) return undefined;
    if (id === dragId || (dragId != null && id.startsWith(dragId + "/"))) return undefined;
    return id;
  }

  function rowAt(target) {
    return /** @type {HTMLElement|null} */ (
      /** @type {HTMLElement} */ (target)?.closest?.("[data-node-id]") ?? null
    );
  }

  function highlightDrop(target) {
    clearDrop();
    if (!host) return;
    if (target == null) {
      host.classList.add("is-drop-root");
      return;
    }
    for (const row of host.querySelectorAll("[data-node-id]")) {
      if (/** @type {HTMLElement} */ (row).dataset.nodeId === target) {
        row.classList.add("is-drop-target");
        break;
      }
    }
  }

  function clearDrop() {
    if (!host) return;
    host.classList.remove("is-drop-root");
    for (const row of host.querySelectorAll(".is-drop-target")) {
      row.classList.remove("is-drop-target");
    }
  }

  // ── Host element ──────────────────────────────────────────────────

  const hostClass = ["pcui-tree", variant === "compact" ? "pcui-tree--compact" : "", className]
    .filter(Boolean)
    .join(" ");

  /** @type {Record<string, any>} */
  const hostProps = {
    role: "tree",
    tabindex: "0",
    // Merge caller's style on top of the widget's class hint so apps can
    // pass `style: {}` and still get the widget's own class composition.
    style: { ...(callerStyle || null), className: hostClass },
    hidden,
    ref: (el) => {
      host = el;

      // Right-click → onContext.
      el.addEventListener("contextmenu", (e) => {
        const me = /** @type {MouseEvent} */ (e);
        const rowEl = rowAt(me.target);
        const node = rowEl
          ? findNode(/** @type {any} */ (rowEl).dataset.nodeId, getNodes())
          : null;
        me.preventDefault();
        onContext?.({
          id: node ? node.id : null,
          node,
          kind: node ? (Array.isArray(node.children) ? "branch" : "leaf") : "root",
          x: me.clientX,
          y: me.clientY,
        });
      });

      if (dndOn) {
        el.addEventListener("dragover", (e) => {
          if (dragId == null) return;
          const de = /** @type {DragEvent} */ (e);
          const target = dropTarget(rowAt(de.target));
          if (target === undefined) return;
          de.preventDefault();
          if (de.dataTransfer) de.dataTransfer.dropEffect = "move";
          highlightDrop(target);
        });
        el.addEventListener("dragleave", (e) => {
          const de = /** @type {DragEvent} */ (e);
          if (de.target === el || !el.contains(/** @type {Node} */ (de.relatedTarget))) {
            clearDrop();
          }
        });
        el.addEventListener("drop", (e) => {
          if (dragId == null) return;
          const de = /** @type {DragEvent} */ (e);
          const target = dropTarget(rowAt(de.target));
          clearDrop();
          const source = dragId;
          dragId = null;
          if (target === undefined) return;
          de.preventDefault();
          onMove?.({ sourceId: source, targetId: target });
        });
      }

      // ── Imperative setters used by app code ────────────────────────
      // These are the modern surface. The get/set accessors below
      // preserve legacy `treeEl.nodes = …` writes that haven't been
      // migrated yet — both update the same signals.

      /** @type {any} */ (el).setNodes = (arr) => {
        setNodesSig(Array.isArray(arr) ? arr : []);
      };
      /** @type {any} */ (el).setExpanded = (v) => {
        setExpandedSig(normalizeExpanded(v));
      };
      /** @type {any} */ (el).setValue = (v) => {
        setValueSig(v == null ? null : String(v));
      };
      /** @type {any} */ (el).expand = (id) => {
        if (getExpanded().has(id)) return;
        const next = new Set(getExpanded());
        next.add(id);
        setExpandedSig(next);
      };
      /** @type {any} */ (el).collapse = (id) => {
        if (!getExpanded().has(id)) return;
        const next = new Set(getExpanded());
        next.delete(id);
        setExpandedSig(next);
      };
      /** @type {any} */ (el).find = (id) => findNode(id, getNodes());

      Object.defineProperty(el, "nodes", {
        configurable: true,
        get() {
          return getNodes();
        },
        set(v) {
          /** @type {any} */ (this).setNodes(v);
        },
      });
      Object.defineProperty(el, "expanded", {
        configurable: true,
        get() {
          return new Set(getExpanded());
        },
        set(v) {
          /** @type {any} */ (this).setExpanded(v);
        },
      });
      Object.defineProperty(el, "value", {
        configurable: true,
        get() {
          return getValue();
        },
        set(v) {
          /** @type {any} */ (this).setValue(v);
        },
      });

      if (typeof ref === "function") ref(el);
    },
  };

  // Reactive children — pass as a variadic child arg so Solid's
  // insert() wires the function as a tracked effect (re-runs on any
  // signal read inside, swapping rendered rows). Note: primitive's
  // splitProps drops a `children:` prop, so it MUST ride here.
  const childrenThunk = () => {
    const nodesNow = getNodes();
    const expandedNow = getExpanded();
    const valueNow = getValue();
    return flatten(nodesNow, expandedNow).map((entry) =>
      buildRow(entry, valueNow, expandedNow),
    );
  };

  return Box(hostProps, childrenThunk);
}
