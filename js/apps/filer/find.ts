// Filer's Find — recursive name search rooted at the window's current folder,
// piped into the folder-view via its entries-override so selection / open /
// styling all apply unchanged. Port of v1 js/apps/filer/find.js + the
// .cb-filer-find bar styling.
//
//   const find = createFilerFind({ getCurrentPath: () => path() });
//   // place find.render as an accessor child (the bar, hidden when closed);
//   // pass FolderView entries={() => find.results()}.
//   find.open() / find.close() / find.isOpen()
//
// COMPARTMENT CONSTRAINT: app code has no setTimeout (SES globals = {console}) —
// pc-os/time.timeout provides the host timer. Typing debounces the walk by 180ms
// (v1 find.js DEBOUNCE_MS), so a fast typist kicks ONE walk after they pause, not
// one per keystroke; Enter force-flushes the pending search immediately. A
// monotonic token additionally cancels any stale in-flight walk. The walk is
// result-capped + depth-bounded so a search at "/" can't blow up the UI.
import { Box, Input, Icon, Text } from "pc-ui";
import { createSignal } from "solid";
import type { WidgetTree } from "pc-ui";
import { list as vfsList } from "pc-os/vfs";
import { timeout } from "pc-os/time";

const DEBOUNCE_MS = 180;


const MAX_RESULTS = 500;
const MAX_DEPTH = 16;
// Skipped subtrees — noisy/expensive and rarely wanted in a name search from
// /Home. Only skipped when the search STARTS outside them (open Find inside
// /Home/Trash and it'll search there).
const SKIP_PREFIXES = ["/Home/Trash", "/Network"];

interface FsEntry {
  path: string;
  name: string;
  label?: string;
  type: string;
}

// vfsList crosses the SES membrane from the untyped v1 VFS (checkJs:false), so
// it resolves to `Promise<any>`. Rather than blind-assert the shape, validate
// each listing entry at the boundary and project it to a typed FsEntry,
// defaulting the optional/missing fields. Entries that aren't objects are
// dropped. This replaces the old `(await vfsList()) as FsEntry[]` cast with a
// real runtime narrowing of `unknown`.
// Type guard: narrows `unknown` to an index-readable record without an
// assertion, so the field reads below stay assertion-free under strict mode.
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function toFsEntries(value: unknown): FsEntry[] {
  if (!Array.isArray(value)) return [];
  // Array.isArray widens elements to `any`; iterate as `unknown` so each guard
  // below performs real type-narrowing instead of riding on `any`.
  const items: readonly unknown[] = value;
  const out: FsEntry[] = [];
  for (const raw of items) {
    if (!isRecord(raw)) continue;
    const path = typeof raw.path === "string" ? raw.path : "";
    const name = typeof raw.name === "string" ? raw.name : "";
    const type = typeof raw.type === "string" ? raw.type : "";
    const entry: FsEntry = { path, name, type };
    if (typeof raw.label === "string") entry.label = raw.label;
    out.push(entry);
  }
  return out;
}

function shouldSkip(path: string, root: string): boolean {
  for (const p of SKIP_PREFIXES) {
    if (root === p || root.startsWith(p + "/")) continue;
    if (path === p || path.startsWith(p + "/")) return true;
  }
  return false;
}

export interface FilerFind {
  // Reactive accessor → the find bar spec (null when closed). Accessor child.
  render: () => WidgetTree;
  // Entries override for FolderView — the current results, or null (no override).
  results: () => FsEntry[] | null;
  isOpen: () => boolean;
  open: () => void;
  close: () => void;
}

const BAR_STYLE = {
  flex: "0 0 auto",
  display: "flex",
  alignItems: "center",
  gap: "6px",
  padding: "4px 6px",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "rgb(var(--c-accent) / 0.04)",
};
const INPUT_STYLE = {
  flex: "1 1 auto",
  minWidth: 0,
  padding: "2px 6px",
  background: "var(--bg-input)",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  color: "inherit",
  font: "inherit",
  "&:focus": { outline: "none", borderColor: "rgb(var(--c-accent) / 0.7)" },
};
const COUNT_STYLE = { flex: "0 0 auto", color: "rgb(var(--c-fg) / 0.6)", fontVariantNumeric: "tabular-nums" };
const SCOPE_STYLE = { flex: "0 0 auto", color: "rgb(var(--c-fg) / 0.45)", whiteSpace: "nowrap" as const };
const CLOSE_STYLE = {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "1px 3px",
  border: 0,
  background: "transparent",
  color: "inherit",
  cursor: "var(--cursor-pointer)",
  "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
};

export function createFilerFind(opts: { getCurrentPath: () => string }): FilerFind {
  const [open, setOpen] = createSignal<boolean>(false);
  const [results, setResults] = createSignal<FsEntry[] | null>(null);
  const [countText, setCountText] = createSignal<string>("");
  let token = 0;

  // Debounce: a keystroke schedules the walk DEBOUNCE_MS later, replacing any
  // pending one; Enter (or clearing the field) flushes immediately. `lastValue`
  // is the latest input so the flush searches the current text.
  let cancelDebounce: (() => void) | null = null;
  let lastValue = "";
  const cancelPending = (): void => {
    if (cancelDebounce) {
      cancelDebounce();
      cancelDebounce = null;
    }
  };
  const onType = (v: string): void => {
    lastValue = v;
    cancelPending();
    // An empty field clears immediately (no point waiting to show "no search").
    if (v.trim() === "") {
      void runSearch("");
      return;
    }
    cancelDebounce = timeout(DEBOUNCE_MS, () => {
      cancelDebounce = null;
      void runSearch(v);
    });
  };
  const flush = (): void => {
    cancelPending();
    void runSearch(lastValue);
  };

  const runSearch = async (raw: string): Promise<void> => {
    const q = raw.trim().toLowerCase();
    token++;
    const my = token;
    if (!q) {
      setResults(null);
      setCountText("");
      return;
    }
    const root = opts.getCurrentPath();
    const hits: FsEntry[] = [];
    const queue: { path: string; depth: number }[] = [{ path: root, depth: 0 }];
    while (queue.length) {
      if (my !== token) return; // a newer query superseded us
      const job = queue.shift();
      if (!job) break; // queue.length guards this, but narrow the T | undefined
      const { path, depth } = job;
      if (depth > MAX_DEPTH) continue;
      let entries: FsEntry[] = [];
      try {
        entries = toFsEntries(await vfsList(path)); // awaiting yields to the loop
      } catch {
        continue;
      }
      if (my !== token) return;
      for (const e of entries) {
        if (hits.length >= MAX_RESULTS) break;
        const name = (e.label || e.name || "").toLowerCase();
        if (name.includes(q)) hits.push(e);
        if (e.type === "folder" && e.path && !shouldSkip(e.path, root)) {
          queue.push({ path: e.path, depth: depth + 1 });
        }
      }
      setResults(hits.slice()); // stream results in as the walk progresses
      if (hits.length >= MAX_RESULTS) break;
    }
    if (my !== token) return;
    const capped = hits.length >= MAX_RESULTS;
    setResults(hits.slice());
    setCountText(
      hits.length === 0 ? "No matches" : `${hits.length}${capped ? "+" : ""} match${hits.length === 1 ? "" : "es"}`,
    );
  };

  const close = (): void => {
    token++; // invalidate any in-flight walk
    cancelPending(); // drop a queued debounced walk
    lastValue = "";
    setOpen(false);
    setResults(null);
    setCountText("");
  };

  const render = (): WidgetTree => {
    if (!open()) return null;
    // data-*/aria- hooks are declared at construction in each widget's props bag
    // (Box/Input forward them into the emitted spec's attrs).
    const closeBtn = Box({
      role: "button",
      tabIndex: 0,
      style: CLOSE_STYLE,
      "aria-label": "Close find",
      "data-find-close": "",
      onClick: () => close(),
      children: Icon({ name: "px-close", size: 14 }),
    });
    const input = Input({
      type: "search",
      placeholder: "Find",
      autofocus: true,
      "data-find-input": "",
      style: INPUT_STYLE,
      onInput: (v: string) => onType(v),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close();
        } else if (e.key === "Enter") {
          // Force-flush the pending debounced search (v1 find.js:205-212).
          e.stopPropagation();
          e.preventDefault();
          flush();
        }
      },
    });
    // Scope hint: "in <folder>" tells the user the search is rooted at the
    // current folder, not the whole VFS (v1 .cb-filer-find-scope).
    const root = opts.getCurrentPath();
    const scopeName = root === "/" ? "PC" : root.slice(root.lastIndexOf("/") + 1) || "/";
    const bar = Box({
      style: BAR_STYLE,
      "data-find-bar": "",
      children: [
        Icon({ name: "px-search", size: 14, style: { flex: "0 0 auto", color: "rgb(var(--c-fg) / 0.6)" } }),
        input,
        Text({ style: SCOPE_STYLE, "data-find-scope": "", children: `in ${scopeName}` }),
        Text({ style: COUNT_STYLE, children: countText() }),
        closeBtn,
      ],
    });
    return bar;
  };

  return {
    render,
    results: () => results(),
    isOpen: () => open(),
    open: () => setOpen(true),
    close,
  };
}
