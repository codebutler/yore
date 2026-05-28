// Filer's Find feature — recursive name search rooted at the window's
// current folder, with results piped into the existing folder-view
// (entries override) so all the normal selection / open / drag / icon
// styling apply unchanged.
//
//   const find = createFilerFind({ getCurrentPath, onResults, onClose });
//   find.open();           // show the bar, focus the input
//   find.close();          // hide + clear results, return to live listing
//   find.isOpen();         // boolean
//   find.el;               // the bar element to mount above the body row
//
// The walker is shallow-first and capped at MAX_RESULTS so a search at /
// can't blow up the UI; deeper hits keep streaming in as they're found.
// Each open() resets a token so an in-flight walk from the previous query
// is discarded before its results land.

import { list as vfsList } from "../../vfs/index.js";
import { tooltip } from "../../tooltip.js";

const MAX_RESULTS = 500;
const MAX_DEPTH = 16;
const DEBOUNCE_MS = 180;

// Folders the walker skips — Trash and Network shares are noisy /
// expensive to traverse and rarely what the user wants in a name search
// from /Home. The user can still open the find from inside them.
const SKIP_PREFIXES = ["/Home/Trash", "/Network"];

function shouldSkipChild(path, rootPath) {
  // Only skip if we're starting OUTSIDE the skipped subtree — once the
  // user opens Find while already inside /Home/Trash, search it.
  for (const p of SKIP_PREFIXES) {
    if (rootPath === p || rootPath.startsWith(p + "/")) continue;
    if (path === p || path.startsWith(p + "/")) return true;
  }
  return false;
}

/**
 * @param {{
 *   getCurrentPath: () => string,
 *   onResults: (entries: any[] | null) => void,
 *   onClose: () => void,
 * }} opts
 */
export function createFilerFind(opts) {
  const { getCurrentPath, onResults, onClose } = opts;

  const bar = document.createElement("div");
  bar.className = "cb-filer-find";
  bar.hidden = true;

  const glyph = document.createElement("span");
  glyph.className = "px-icon px-search cb-filer-find-glyph";
  glyph.setAttribute("aria-hidden", "true");
  bar.appendChild(glyph);

  const input = document.createElement("input");
  input.type = "search";
  input.className = "cb-filer-find-input";
  input.placeholder = "Find";
  input.setAttribute("aria-label", "Find");
  bar.appendChild(input);

  const scope = document.createElement("span");
  scope.className = "cb-filer-find-scope";
  bar.appendChild(scope);

  const count = document.createElement("span");
  count.className = "cb-filer-find-count";
  bar.appendChild(count);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "cb-filer-find-close";
  const closeGlyph = document.createElement("span");
  closeGlyph.className = "px-icon px-close";
  closeGlyph.setAttribute("aria-hidden", "true");
  closeBtn.appendChild(closeGlyph);
  tooltip(closeBtn, "Close find (Esc)");
  closeBtn.setAttribute("aria-label", "Close find");
  bar.appendChild(closeBtn);

  let open = false;
  let debounceTimer = 0;
  // Monotonic search token — each new query bumps it; in-flight walks
  // check it before yielding results so a stale walk can't overwrite a
  // newer one's output.
  let walkToken = 0;

  function setCount(n, capped) {
    if (!input.value.trim()) {
      count.textContent = "";
      return;
    }
    if (n === 0) count.textContent = "No matches";
    else count.textContent = String(n) + (capped ? "+" : "") + (n === 1 ? " match" : " matches");
  }

  function updateScope() {
    const p = getCurrentPath();
    const name = p === "/" ? "PC" : p.slice(p.lastIndexOf("/") + 1) || "/";
    scope.textContent = "in " + name;
  }

  function showFn() {
    if (open) {
      input.focus();
      input.select();
      return;
    }
    open = true;
    bar.hidden = false;
    updateScope();
    // Don't auto-run a search when first opening — just reveal the bar.
    // If the user re-opens find while it already has text, re-run.
    if (input.value.trim()) runSearch();
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
  }

  function closeFn() {
    if (!open) return;
    open = false;
    bar.hidden = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = 0;
    }
    walkToken++; // invalidate any in-flight walk
    count.textContent = "";
    onClose();
  }

  function runSearch() {
    const q = input.value.trim().toLowerCase();
    walkToken++;
    const token = walkToken;
    if (!q) {
      // Empty query — drop the entries override entirely so the folder
      // view falls back to a normal listing of the current folder. The
      // bar stays visible so the user can keep typing.
      setCount(0, false);
      onResults(null);
      return;
    }
    const root = getCurrentPath();
    // Stream results in batches so a long walk paints progressively. The
    // walker pushes into `hits` as it goes; we re-emit on each batch flush.
    /** @type {any[]} */
    const hits = [];
    let capped = false;
    let pending = false;
    let lastEmit = 0;
    function flush() {
      if (token !== walkToken) return;
      onResults(hits.slice());
      setCount(hits.length, capped);
      lastEmit = Date.now();
      pending = false;
    }
    function schedule() {
      if (pending) return;
      pending = true;
      const since = Date.now() - lastEmit;
      // 100ms throttle so we don't repaint per-entry on a fast walk.
      setTimeout(flush, Math.max(0, 100 - since));
    }
    walk(
      root,
      q,
      hits,
      () => capped,
      schedule,
      token,
      () => walkToken,
    ).then(
      (wasCapped) => {
        if (token !== walkToken) return;
        capped = !!wasCapped;
        flush();
      },
      (err) => {
        console.error("[filer/find] walk failed:", err);
        if (token !== walkToken) return;
        flush();
      },
    );
  }

  input.addEventListener("input", () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      debounceTimer = 0;
      runSearch();
    }, DEBOUNCE_MS);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeFn();
    } else if (e.key === "Enter") {
      // Force-flush whatever debounce had pending.
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = 0;
      }
      runSearch();
    }
  });
  closeBtn.addEventListener("click", closeFn);

  return {
    el: bar,
    open: showFn,
    close: closeFn,
    isOpen: () => open,
    refreshScope: updateScope,
    focusInput: () => {
      input.focus();
      input.select();
    },
  };
}

// Recursive walk. Yields between folders so the UI can paint. The
// callback signature lets `runSearch` poll for cancellation without
// closures-of-closures: getActiveToken() returns the latest token, ours
// is `token` — bail when they diverge.
async function walk(rootPath, query, hits, isCapped, onBatch, token, getActiveToken) {
  /** @type {string[]} */
  const queue = [rootPath];
  /** @type {Map<string, number>} */
  const depths = new Map();
  depths.set(rootPath, 0);

  let lastYield = 0;
  let lastReport = 0;
  let batchSinceReport = 0;

  while (queue.length) {
    if (token !== getActiveToken()) return false;
    const path = /** @type {string} */ (queue.shift());
    const depth = depths.get(path) || 0;
    if (depth > MAX_DEPTH) continue;

    /** @type {any[]} */
    let entries = [];
    try {
      entries = await vfsList(path);
    } catch {
      continue;
    }
    if (token !== getActiveToken()) return false;

    for (const e of entries) {
      if (hits.length >= MAX_RESULTS) return true;
      const name = (e.label || e.name || "").toLowerCase();
      if (name && name.includes(query)) {
        hits.push(e);
        batchSinceReport++;
      }
      if (e.type === "folder" && e.path && !shouldSkipChild(e.path, rootPath)) {
        queue.push(e.path);
        depths.set(e.path, depth + 1);
      }
    }

    // Periodic UI updates so long walks paint as they progress.
    if (batchSinceReport > 0 && Date.now() - lastReport > 120) {
      onBatch();
      lastReport = Date.now();
      batchSinceReport = 0;
    }
    // Yield to the event loop every ~50ms so the input stays responsive.
    if (Date.now() - lastYield > 50) {
      await new Promise((r) => setTimeout(r, 0));
      lastYield = Date.now();
      if (token !== getActiveToken()) return false;
    }
  }
  if (batchSinceReport > 0) onBatch();
  return hits.length >= MAX_RESULTS;
}
