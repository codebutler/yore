// Task button strip — the window-switcher flex region between Quick Launch and
// the Tray. Owns TOPIC_WINDOWS_CHANGED subscription, enter/leave diff-animate,
// drag-reorder userOrder list, MutationObserver for win attribute changes, and
// the active-state/minimized/attention live mutations.
//
// Exports:
//   TaskStrip(): ElementSpec  — the outer <Box data-task-strip> slot spec.
//   startTaskStrip(el, launchApp): () => void — live wiring; returns teardown.
//
// Host-realm (js/system/**): DOM access is permitted.
import { Box } from "/js/ui/primitives.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";
import { realize } from "/js/runtime/renderer/renderer.ts";
import { withActiveCss } from "/js/runtime/renderer/active-emotion.ts";
import { globalCss } from "/js/runtime/renderer/global-emotion.ts";
import {
  listWindows,
  activeWindow,
  minimizeWindow,
  restoreWindow,
  activate,
  getWindow,
  setChangeNotifier,
} from "/js/runtime/chrome-host/window-manager/index.ts";
import {
  iconForWindow,
  titleFor,
  type WindowTaskEntry,
} from "./types.ts";
import {
  taskButtonSpec,
  injectTaskButtonKeyframes,
  wrapTaskButtonDnd,
  openButtonContextMenu,
  applyActiveStyle,
  applyMinStyle,
  applyAttentionStyle,
} from "./task-button.tsx";

// ── Strip container style ─────────────────────────────────────────────────────

// v1 .cb-tasks: flex:1, gap:2px, padding:2px, overflow:hidden.
const STRIP_STYLE: StyleObject = {
  display: "flex",
  alignItems: "stretch",
  flex: "1 1 auto",
  minWidth: "0",
  gap: "2px",
  padding: "2px",
  overflow: "hidden",
};

/**
 * Outer container spec for the task strip slot. Realized by taskbar.tsx;
 * startTaskStrip() drives it live.
 */
export function TaskStrip(): ElementSpec {
  return <Box style={STRIP_STYLE} data-task-strip="" />;
}

// ── Leave animation delay ─────────────────────────────────────────────────────

const TASK_BTN_LEAVE_MS = 200; // v1 task-buttons.js:119 setTimeout 200ms

// ── Task click handler ────────────────────────────────────────────────────────

function onTaskClick(key: string): void {
  const e = getWindow(key);
  if (!e) return;
  if (e.minimized) restoreWindow(key);
  else if (activeWindow()?.instanceKey === key) minimizeWindow(key);
  else activate(key);
}

// ── Render strip (diff + animate) ─────────────────────────────────────────────

/**
 * Diff the current listWindows() against the DOM, entering/leaving buttons as
 * needed, respecting userOrder, and updating active/minimized/attention state
 * via direct style mutation (avoids full re-realize for state-only changes).
 */
function renderStrip(
  strip: HTMLElement,
  userOrder: string[],
  launchApp: (id: string) => void,
  onReorder: (from: string, to: string, before: boolean) => void,
): void {
  injectTaskButtonKeyframes();
  const activeKey = activeWindow()?.instanceKey ?? null;

  // All eligible windows.
  const all = listWindows().filter((w) => w.taskbarEligible);

  // Resolve ordered list: user-ordered first, then newcomers at the end.
  // syncUserOrder prunes closed windows and appends newcomers.
  const allKeys = new Set(all.map((w) => w.instanceKey));
  // Remove stale keys from userOrder.
  for (let i = userOrder.length - 1; i >= 0; i--) {
    if (!allKeys.has(userOrder[i])) userOrder.splice(i, 1);
  }
  // Append newcomers (preserve existing userOrder order).
  const userSet = new Set(userOrder);
  for (const w of all) {
    if (!userSet.has(w.instanceKey)) {
      userOrder.push(w.instanceKey);
      userSet.add(w.instanceKey);
    }
  }

  // Build ordered list of WindowEntry from userOrder.
  const entryMap = new Map(all.map((w) => [w.instanceKey, w]));
  const current: typeof all = userOrder.map((k) => entryMap.get(k)).filter((x): x is NonNullable<typeof x> => x != null);

  // Index existing DOM nodes.
  const existing = new Map<string, HTMLElement>();
  for (const child of Array.from(strip.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const key = child.dataset["taskButton"];
    if (key) existing.set(key, child);
  }

  const nextKeys = new Set(current.map((w) => w.instanceKey));

  // Remove buttons no longer in the list: stamp leaving, delay removal.
  for (const [key, el] of existing) {
    if (!nextKeys.has(key)) {
      existing.delete(key);
      el.setAttribute("data-state", "leaving");
      setTimeout(() => {
        if (el.parentNode === strip) strip.removeChild(el);
      }, TASK_BTN_LEAVE_MS);
    }
  }

  // Walk desired order, inserting/updating.
  let insertBefore: ChildNode | null = null;

  for (const w of current) {
    const isActive = w.instanceKey === activeKey;
    const taskEntry: WindowTaskEntry = {
      instanceKey: w.instanceKey,
      title: titleFor(w),
      icon: iconForWindow(w),
      minimized: w.minimized ?? false,
      attention: w.el.hasAttribute("attention"),
      iconImg: w.el.dataset["iconImg"] ?? undefined,
      taskLabel: w.el.getAttribute("task-label") ?? undefined,
    };

    const existingNode = existing.get(w.instanceKey);
    if (existingNode) {
      // Update state directly — avoid full re-realize for active/min/attention.
      applyActiveStyle(existingNode, isActive);
      applyMinStyle(existingNode, taskEntry.minimized);
      applyAttentionStyle(existingNode, taskEntry.attention);

      // Update label text (task-label attribute may have changed).
      // Target only the label span — NOT the Icon glyph span (which carries a
      // mask-image background and no text; injecting the title into it would
      // corrupt the glyph and double the text in the layout).
      const labelSpan = existingNode.querySelector<HTMLElement>("[data-task-label]");
      if (labelSpan && labelSpan.textContent !== taskEntry.title) {
        labelSpan.textContent = taskEntry.title;
      }

      // Reorder if needed.
      if (insertBefore !== null && existingNode !== insertBefore) {
        strip.insertBefore(existingNode, insertBefore);
      } else if (insertBefore === null && existingNode.nextSibling !== null) {
        const hasLeavingAfter = (): boolean => {
          let sib = existingNode.nextSibling;
          while (sib) {
            if (sib instanceof HTMLElement && sib.getAttribute("data-state") !== "leaving") return false;
            sib = sib.nextSibling;
          }
          return true;
        };
        if (!hasLeavingAfter()) strip.appendChild(existingNode);
      }
    } else {
      // New button — realize, stamp entering, insert, then rAF-flip to open.
      const spec = taskButtonSpec(taskEntry, isActive, () => onTaskClick(w.instanceKey));
      const realized = withActiveCss(globalCss, () => realize(spec));
      if (!(realized instanceof HTMLElement)) throw new Error("taskButtonSpec did not produce an HTMLElement");
      const newEl: HTMLElement = realized;

      // Apply minimized/attention state on fresh nodes (they may be born minimized).
      applyMinStyle(newEl, taskEntry.minimized);
      applyAttentionStyle(newEl, taskEntry.attention);

      // Wire DnD reorder.
      wrapTaskButtonDnd(newEl, w.instanceKey, onReorder);

      // Wire right-click context menu. stopPropagation is handled inside
      // openButtonContextMenu (v1 task-buttons.js:145-149).
      newEl.addEventListener("contextmenu", (e: MouseEvent) => {
        openButtonContextMenu(e, w.instanceKey, launchApp);
      });

      newEl.setAttribute("data-state", "entering");
      if (insertBefore !== null) strip.insertBefore(newEl, insertBefore);
      else strip.appendChild(newEl);

      requestAnimationFrame(() => {
        if (newEl.parentNode === strip) newEl.removeAttribute("data-state");
      });
    }

    // Advance insertion cursor.
    const placed = existing.get(w.instanceKey) ?? strip.lastElementChild;
    insertBefore = placed ? placed.nextSibling : null;
  }
}

// ── MutationObserver for window attribute changes ─────────────────────────────

/**
 * Watch label / task-label / icon / data-icon-img / attention attribute changes
 * on cb-window nodes (these mutate without a TOPIC_WINDOWS_CHANGED event — e.g.
 * Amp updates task-label mid-play). Triggers a strip rebuild on any match.
 */
function installWindowAttrObserver(
  strip: HTMLElement,
  userOrder: string[],
  launchApp: (id: string) => void,
  onReorder: (from: string, to: string, before: boolean) => void,
): MutationObserver {
  const WATCHED_ATTRS = new Set(["label", "task-label", "icon", "data-icon-img", "attention"]);
  const observer = new MutationObserver((mutations) => {
    let relevant = false;
    for (const m of mutations) {
      if (m.type === "attributes" && WATCHED_ATTRS.has(m.attributeName ?? "")) {
        relevant = true;
        break;
      }
      if (m.type === "childList") {
        // Watch for new cb-window nodes added to the body.
        for (const node of Array.from(m.addedNodes)) {
          if (node instanceof HTMLElement && node.tagName.toLowerCase() === "cb-window") {
            relevant = true;
            break;
          }
        }
      }
    }
    if (relevant) renderStrip(strip, userOrder, launchApp, onReorder);
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: Array.from(WATCHED_ATTRS),
    subtree: true,
    childList: true,
  });
  return observer;
}

// ── Public mount ──────────────────────────────────────────────────────────────

/**
 * Wire the task strip live. `launchApp` is the boot's app launcher (passed
 * through for Pin-to-Taskbar and potential future app-open from context menu).
 * Returns a teardown that disconnects all subscriptions.
 */
export function startTaskStrip(
  stripEl: HTMLElement,
  launchApp: (id: string) => void,
): () => void {
  // In-memory user order for drag-reorder persistence. Initialized from
  // listWindows() order; updated by DnD drops.
  const userOrder: string[] = [];

  const onReorder = (fromKey: string, toKey: string, before: boolean): void => {
    const fromIdx = userOrder.indexOf(fromKey);
    const toIdx = userOrder.indexOf(toKey);
    if (fromIdx < 0 || toIdx < 0) return;
    userOrder.splice(fromIdx, 1);
    const newIdx = userOrder.indexOf(toKey);
    userOrder.splice(before ? newIdx : newIdx + 1, 0, fromKey);
    renderStrip(stripEl, userOrder, launchApp, onReorder);
  };

  const rebuild = (): void => renderStrip(stripEl, userOrder, launchApp, onReorder);

  // Drive rebuild on window-set changes.
  setChangeNotifier(rebuild);
  rebuild();

  // Drive rebuild on window attribute mutations.
  const observer = installWindowAttrObserver(stripEl, userOrder, launchApp, onReorder);

  return (): void => {
    setChangeNotifier(() => {});
    observer.disconnect();
  };
}
