// Popup registry — system-internal coordination for every transient popup
// (Menu / MenuButton dropdown / ContextMenu / Autocomplete / Popover / Tooltip /
// modal Dialog). Spec §"Popup lifecycle and coordination" is the authority.
//
// SYSTEM-SIDE, NOT in the SES module map — apps never see it. Every popup widget,
// on mount, registers a PopupRecord here (its owner window, its parent popup if
// nested, its close-trigger flags, and a host-provided close() + element ref).
// The registry maintains the parent chain and cascades close events:
//   - window focus loss → close menus/contextmenus/autocompletes + tooltips;
//     popovers stay unless closeOnFocusLoss; modal dialogs are unaffected.
//   - window close      → ALL popups owned by that window close.
//   - app quit          → ALL popups owned by any of the app's windows close.
//   - Esc               → close the single topmost layer (kind-priority order).
//   - click outside      → close just the popups the click fell outside of
//                          (self + descendants), where closeOnClickOutside.
// Closing a parent always cascades to its descendants.
//
// This module imports nothing DOM at load (so it's headless-testable under
// bun); `installPopupTriggers(document)` is the thin wiring layer that turns
// real focus/keydown/pointer events into calls on the pure ops below — it is
// exercised in Playwright once the popup widgets land.

/** Popup-coordination taxonomy — drives Esc precedence + the open/close cascade.
 *  Owned here (the registry that coordinates popups by kind); the menu opener +
 *  menu-controller import it. */
export type PopupKind =
  | "contextmenu"
  | "menu"
  | "menubutton"
  | "autocomplete"
  | "popover"
  | "tooltip"
  | "dialog";

export interface PopupRecord {
  id: string;
  kind: PopupKind;
  // The owning window's instanceKey, or null for system-owned popups (Start
  // menu, tray menu, toasts) which app/window lifecycle never closes.
  ownerWindow: string | null;
  // The parent popup id for a nested popup (Menu → submenu Popover), else null.
  parent: string | null;
  closeOnFocusLoss: boolean;
  closeOnClickOutside: boolean;
  closeOnEsc: boolean;
  // The popup's own teardown — wired host-side; the registry calls it to close.
  close: () => void;
  // Host-provided containment predicate for click-outside (true if `target` is
  // inside the popup's subtree). Optional (tooltips / system popups may omit it →
  // treated as never-containing). Takes a Node, returns a boolean — no element
  // crosses out, so the registry stays agnostic of the realized node.
  contains?: (target: Node | null) => boolean;
}

// Esc / "topmost" precedence — index 0 is closed FIRST (spec order: ContextMenu →
// Menu → MenuButton → Autocomplete → Popover → Dialog).
const ESC_PRIORITY: PopupKind[] = [
  "contextmenu",
  "menu",
  "menubutton",
  "autocomplete",
  "popover",
  "dialog",
];

// Kinds that close on window-focus-loss by default (menus + transient pickers +
// tooltips). Popovers and dialogs are NOT here — popovers opt in via
// closeOnFocusLoss; modal dialogs are focus-trapped and unaffected.
const CLOSES_ON_FOCUS_LOSS_BY_DEFAULT = new Set<PopupKind>([
  "contextmenu",
  "menu",
  "menubutton",
  "autocomplete",
  "tooltip",
]);

// Insertion-ordered registry. A Map preserves registration order, which is the
// stacking order the cascade + topmost logic relies on.
const records = new Map<string, PopupRecord>();

// Register a popup. Returns an unregister fn the widget calls on its OWN teardown
// (removes the record WITHOUT calling close() — the widget is already closing).
export function registerPopup(rec: PopupRecord): () => void {
  records.set(rec.id, rec);
  return () => {
    records.delete(rec.id);
  };
}

// True if `maybeAncestorId` is `id` or anywhere up `id`'s parent chain.
function isDescendantOf(id: string, maybeAncestorId: string): boolean {
  let cur: string | null = id;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (cur === maybeAncestorId) return true;
    seen.add(cur);
    cur = records.get(cur)?.parent ?? null;
  }
  return false;
}

// Close a set of records deepest-first (descendants before ancestors) so a
// parent's teardown never races its children. Each close() is called once; the
// record is removed. close() throwing must not abort the cascade.
function closeRecords(ids: string[]): void {
  const ordered = ids
    .filter((id) => records.has(id))
    .sort((a, b) => depth(b) - depth(a)); // deepest (highest depth) first
  for (const id of ordered) {
    const rec = records.get(id);
    if (!rec) continue;
    records.delete(id);
    try {
      rec.close();
    } catch (err) {
      console.error(`[popup-registry] popup "${id}" close() threw`, err);
    }
  }
}

function depth(id: string): number {
  let d = 0;
  let cur: string | null = id;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    cur = records.get(cur)?.parent ?? null;
    if (cur) d++;
  }
  return d;
}

// Close a popup and all its descendants (parent-chain cascade).
export function closePopup(id: string): void {
  if (!records.has(id)) return;
  const victims = [...records.keys()].filter((k) => isDescendantOf(k, id));
  closeRecords(victims);
}

// Window closed → every popup it owns closes (incl. dialogs; the modal host
// rejects those as "parent-closed").
export function closeOwnedByWindow(windowKey: string): void {
  closeRecords([...records.values()].filter((r) => r.ownerWindow === windowKey).map((r) => r.id));
}

// App quit → every popup owned by ANY of the app's windows closes.
export function closeOwnedByWindows(windowKeys: Iterable<string>): void {
  const keys = new Set(windowKeys);
  closeRecords(
    [...records.values()].filter((r) => r.ownerWindow != null && keys.has(r.ownerWindow)).map((r) => r.id),
  );
}

// Window lost focus → close the focus-loss-sensitive popups it owns (menus +
// pickers + tooltips by default; popovers only if closeOnFocusLoss; never
// dialogs). Each close cascades to descendants.
export function onWindowFocusLoss(windowKey: string): void {
  const victims = [...records.values()]
    .filter((r) => r.ownerWindow === windowKey)
    .filter((r) => r.kind !== "dialog")
    .filter((r) => CLOSES_ON_FOCUS_LOSS_BY_DEFAULT.has(r.kind) || r.closeOnFocusLoss)
    .map((r) => r.id);
  closeRecords(victims);
}

// Esc → close the SINGLE topmost layer (kind-priority order; ties broken by most
// recent). Returns true if something closed (so the caller can stop the event).
export function closeTopmost(): boolean {
  const eligible = [...records.values()].filter((r) => r.closeOnEsc);
  if (eligible.length === 0) return false;
  for (const kind of ESC_PRIORITY) {
    // Most-recently-registered of this kind (last in insertion order).
    const ofKind = eligible.filter((r) => r.kind === kind);
    if (ofKind.length > 0) {
      closePopup(ofKind[ofKind.length - 1].id);
      return true;
    }
  }
  return false;
}

// Click outside → close each closeOnClickOutside popup the target fell outside of
// (outside the popup AND outside all its descendants' elements). Processed
// innermost-first; a click inside an ancestor does not close that ancestor.
export function onClickOutside(target: Node | null): void {
  const victims: string[] = [];
  for (const rec of records.values()) {
    if (!rec.closeOnClickOutside) continue;
    if (subtreeContains(rec.id, target)) continue; // click landed inside → keep
    victims.push(rec.id);
  }
  closeRecords(victims);
}

// Does `id`'s subtree (its own element or any descendant popup's element)
// contain `target`?
function subtreeContains(id: string, target: Node | null): boolean {
  if (!target) return false;
  for (const rec of records.values()) {
    if (rec.id !== id && !isDescendantOf(rec.id, id)) continue;
    if (rec.contains?.(target)) return true;
  }
  return false;
}

// Test/lifecycle helper — drop all records WITHOUT calling close (e.g. full
// teardown). Tests use it to reset between cases.
export function _resetPopupRegistry(): void {
  records.clear();
}

// Read-only count (tests / diagnostics).
export function _popupCount(): number {
  return records.size;
}

// ── DOM trigger wiring (host realm; Playwright-verified) ─────────────────────
// Turns real events into calls on the pure ops above. Idempotent per document.
// Esc on the topmost layer; pointerdown anywhere → click-outside sweep. (Window
// focus-loss / close / app-quit are driven by the window-manager + registry,
// not global listeners here.) Called once at boot, NOT at module load — so this
// module stays headless-importable for bun tests.
let triggersInstalled = false;
export function installPopupTriggers(doc: Document): void {
  if (triggersInstalled) return;
  triggersInstalled = true;
  doc.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      // Plain Escape (no Ctrl) closes the topmost popup. Ctrl+Esc is the
      // Start-menu toggle — owned by the keyboard broker's "desktop:ctrl+esc"
      // handler — so we explicitly exclude it here to avoid the race where
      // the registry closes the Start menu and the broker re-opens it.
      // stopImmediatePropagation prevents subsequent capture listeners (the
      // broker) from also handling the same Escape keystroke.
      if (e.key === "Escape" && !e.ctrlKey && closeTopmost()) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    },
    true,
  );
  doc.addEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      // composedPath()[0] is the real (shadow-pierced) target; both slots are
      // EventTarget (DOM spec), so narrow to Node before handing to the pure op.
      const raw: EventTarget | undefined =
        e.composedPath?.()[0] ?? e.target ?? undefined;
      const target: Node | null = raw instanceof Node ? raw : null;
      onClickOutside(target);
    },
    true,
  );
}
