// <cb-tree> — generic tree view with expand/collapse + selection.
//
// Light-DOM custom element. Data-driven (the consumer builds the
// node tree and assigns it via the .nodes property) so callers don't
// have to hand-roll markup for every node:
//
//   const tree = document.createElement('cb-tree');
//   tree.nodes = [
//     { id: 'a', label: 'A', count: 3, children: [
//         { id: 'a/x', label: 'X' },
//         { id: 'a/y', label: 'Y' },
//     ]},
//     { id: 'b', label: 'B' },        // leaf (no `children` array)
//   ];
//   tree.expanded = new Set(['a']);
//   tree.value = 'a/x';
//
//   tree.addEventListener('tree-select', (e) => {
//     // detail: { id, node, kind: 'branch' | 'leaf' }
//   });
//   tree.addEventListener('tree-toggle', (e) => {
//     // detail: { id, node, expanded: boolean }
//   });
//
// Behavior — matches Finder / Internals-registry conventions:
//   - Clicking a branch's twist (chevron) toggles expand/collapse
//   - Clicking elsewhere on a branch row SELECTS the branch AND
//     auto-expands it on the first click
//   - Clicking a leaf row selects it
//   - Selection emits `tree-select`; toggle emits `tree-toggle`
//   - Component owns the rendered DOM and re-renders on any state
//     change (nodes/expanded/value). Stable identity is the node `id`.
//
// Node shape:
//   { id:string, label:string, count?:number,
//     children?: Array<node>,    // presence => branch
//     icon?:string,              // optional px-icon class drawn before
//                                // the label (e.g. 'px-folder')
//     title?:string }            // optional tooltip on the row
//
// Styling: see css/cb-tree.css. Self-contained — renders its rows into its
// own shadow root and adopts both icons.css (the expand/collapse twist + any
// node `icon` is a mask-based .px-icon, whose rule must live inside the shadow)
// and its own sheet, so it styles correctly in a legacy light-DOM app or
// inside an isolated app's shadow root. icons.css is adopted first so the
// component's own glyph sizing overrides win.

import { importCss } from "../css-import.js";
import { iconsSheet } from "../base-sheet.js";

const sheets = await Promise.all([
  iconsSheet(),
  importCss(import.meta.url, "../../css/cb-tree.css"),
]);

class CbTree extends HTMLElement {
  constructor() {
    super();
    /** @type {Array<any>} */ this._nodes = [];
    /** @type {Set<string>} */ this._expanded = new Set();
    /** @type {string | null} */ this._value = null;
  }

  connectedCallback() {
    if (this._init) return;
    this._init = true;
    if (!this.hasAttribute("role")) this.setAttribute("role", "tree");
    // Focusable so a consumer can wire keyboard shortcuts (Delete/F2/…) that
    // act on the current `value`. Clicking a row focuses the host.
    if (!this.hasAttribute("tabindex")) this.setAttribute("tabindex", "0");
    this._root = this.attachShadow({ mode: "open" });
    this._root.adoptedStyleSheets = sheets;
    this._wireRowEvents();
    this._render();
  }

  set nodes(v) {
    this._nodes = Array.isArray(v) ? v : [];
    if (this._init) this._render();
  }
  get nodes() {
    return this._nodes;
  }

  set expanded(v) {
    this._expanded = v instanceof Set ? new Set(v) : new Set(Array.isArray(v) ? v : []);
    if (this._init) this._render();
  }
  /** Returns a copy — mutate the returned Set freely. */
  get expanded() {
    return new Set(this._expanded);
  }

  set value(v) {
    const next = v == null ? null : String(v);
    if (this._value === next) return;
    this._value = next;
    if (this._init) this._render();
  }
  get value() {
    return this._value;
  }

  // Opt-in drag-to-move. When on, rows become draggable and dropping onto a
  // branch (or the empty background = root) emits `tree-move`
  // { sourceId, targetId } — targetId is the branch id, or null for root.
  // Off by default so other cb-tree users are unaffected.
  set dnd(v) {
    this._dnd = !!v;
    if (this._init) this._render();
  }
  get dnd() {
    return !!this._dnd;
  }

  _find(id, nodes = this._nodes) {
    for (const n of nodes) {
      if (n.id === id) return n;
      if (Array.isArray(n.children)) {
        const hit = this._find(id, n.children);
        if (hit) return hit;
      }
    }
    return null;
  }

  /** Expand the given branch id (no-op if already expanded or missing). */
  expand(id) {
    if (this._expanded.has(id)) return;
    this._expanded.add(id);
    if (this._init) this._render();
  }
  /** Collapse the given branch id. */
  collapse(id) {
    if (!this._expanded.has(id)) return;
    this._expanded.delete(id);
    if (this._init) this._render();
  }

  _render() {
    const root = this._root;
    while (root.firstChild) root.removeChild(root.firstChild);
    this._renderNodes(this._nodes, 0);
  }

  _renderNodes(nodes, depth) {
    for (const node of nodes) {
      const isBranch = Array.isArray(node.children);
      this._root.appendChild(this._buildRow(node, depth, isBranch));
      if (isBranch && this._expanded.has(node.id)) {
        this._renderNodes(node.children, depth + 1);
      }
    }
  }

  _buildRow(node, depth, isBranch) {
    const row = document.createElement("div");
    row.className = "cb-tree-row " + (isBranch ? "is-branch" : "is-leaf");
    row.dataset.nodeId = node.id;
    row.style.setProperty("--cb-tree-depth", String(depth));
    if (this._dnd) {
      row.draggable = true;
      row.addEventListener("dragstart", (e) => {
        this._dragId = node.id;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", node.id);
        }
      });
      row.addEventListener("dragend", () => {
        this._dragId = null;
        this._clearDrop();
      });
    }
    if (node.title) row.title = node.title;
    if (node.id === this._value) row.classList.add("is-selected");
    row.setAttribute("role", "treeitem");
    if (isBranch) row.setAttribute("aria-expanded", this._expanded.has(node.id) ? "true" : "false");

    if (isBranch) {
      const twist = document.createElement("span");
      const isOpen = this._expanded.has(node.id);
      twist.className =
        "cb-tree-twist px-icon " + (isOpen ? "px-chevron-down" : "px-chevron-right");
      twist.dataset.role = "twist";
      row.appendChild(twist);
    } else {
      // Reserve the same width as the twist so labels align across
      // branches and leaves at the same depth.
      const spacer = document.createElement("span");
      spacer.className = "cb-tree-leaf-spacer";
      row.appendChild(spacer);
    }

    if (node.icon) {
      const icon = document.createElement("span");
      icon.className = "cb-tree-icon px-icon " + node.icon;
      row.appendChild(icon);
    }

    const label = document.createElement("span");
    label.className = "cb-tree-label";
    label.textContent = node.label || "";
    row.appendChild(label);

    if (node.count != null) {
      const count = document.createElement("span");
      count.className = "cb-tree-count";
      count.textContent = `(${node.count})`;
      row.appendChild(count);
    }

    row.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = /** @type {HTMLElement} */ (e.target);
      const onTwist = target.dataset?.role === "twist";
      if (isBranch && onTwist) {
        this._toggle(node);
        return;
      }
      // Select. If the same node is already selected, still emit so
      // consumers can use the event as an "activate" signal.
      this._value = node.id;
      this._render();
      this.dispatchEvent(
        new CustomEvent("tree-select", {
          detail: { id: node.id, node, kind: isBranch ? "branch" : "leaf" },
          bubbles: true,
          composed: true,
        }),
      );
      // Auto-expand a collapsed branch when its label is clicked — the
      // user's intent is "show me what's in here", same as Finder.
      if (isBranch && !this._expanded.has(node.id)) {
        this._toggle(node);
      }
    });

    return row;
  }

  // Root-level handlers (attached once; survive re-renders since they live on
  // the shadow root, not the rows). Right-click emits `tree-context`; drag/drop
  // (when dnd is on) emits `tree-move`.
  _wireRowEvents() {
    const root = this._root;
    const rowAt = (target) =>
      /** @type {HTMLElement | null} */ (
        /** @type {HTMLElement} */ (target)?.closest?.(".cb-tree-row") ?? null
      );
    root.addEventListener("contextmenu", (e) => {
      const me = /** @type {MouseEvent} */ (e);
      const rowEl = rowAt(me.target);
      const node = rowEl ? this._find(rowEl.dataset.nodeId) : null;
      me.preventDefault();
      this.dispatchEvent(
        new CustomEvent("tree-context", {
          detail: {
            id: node ? node.id : null,
            node,
            kind: node ? (Array.isArray(node.children) ? "branch" : "leaf") : "root",
            x: me.clientX,
            y: me.clientY,
          },
          bubbles: true,
          composed: true,
        }),
      );
    });
    root.addEventListener("dragover", (e) => {
      if (!this._dnd || this._dragId == null) return;
      const de = /** @type {DragEvent} */ (e);
      const target = this._dropTarget(rowAt(de.target));
      if (target === undefined) return; // invalid → no drop here
      de.preventDefault();
      if (de.dataTransfer) de.dataTransfer.dropEffect = "move";
      this._highlightDrop(target);
    });
    root.addEventListener("dragleave", (e) => {
      // Only clear when leaving the tree entirely, not when crossing rows.
      const de = /** @type {DragEvent} */ (e);
      if (de.target === root || !root.contains(/** @type {Node} */ (de.relatedTarget)))
        this._clearDrop();
    });
    root.addEventListener("drop", (e) => {
      if (!this._dnd || this._dragId == null) return;
      const de = /** @type {DragEvent} */ (e);
      const target = this._dropTarget(rowAt(de.target));
      this._clearDrop();
      const source = this._dragId;
      this._dragId = null;
      if (target === undefined) return;
      de.preventDefault();
      this.dispatchEvent(
        new CustomEvent("tree-move", {
          detail: { sourceId: source, targetId: target },
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  // The folder a drop would land in, given the row under the cursor (or null):
  // a branch id, null for the root background, or undefined when invalid (onto
  // a leaf, or onto the dragged node itself / its own subtree).
  _dropTarget(rowEl) {
    if (!rowEl) return null; // background → root
    const id = /** @type {string} */ (rowEl.dataset.nodeId);
    const node = this._find(id);
    if (!node || !Array.isArray(node.children)) return undefined; // leaf
    if (id === this._dragId || id.startsWith(this._dragId + "/")) return undefined; // self/descendant
    return id;
  }

  _highlightDrop(target) {
    this._clearDrop();
    if (target == null) {
      this.classList.add("is-drop-root");
      return;
    }
    for (const row of this._root.querySelectorAll(".cb-tree-row")) {
      if (/** @type {HTMLElement} */ (row).dataset.nodeId === target) {
        row.classList.add("is-drop-target");
        break;
      }
    }
  }

  _clearDrop() {
    this.classList.remove("is-drop-root");
    for (const row of this._root.querySelectorAll(".is-drop-target")) {
      row.classList.remove("is-drop-target");
    }
  }

  _toggle(node) {
    const willExpand = !this._expanded.has(node.id);
    if (willExpand) this._expanded.add(node.id);
    else this._expanded.delete(node.id);
    this._render();
    this.dispatchEvent(
      new CustomEvent("tree-toggle", {
        detail: { id: node.id, node, expanded: willExpand },
        bubbles: true,
        composed: true,
      }),
    );
  }
}
customElements.define("cb-tree", CbTree);
