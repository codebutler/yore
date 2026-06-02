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
// COMPARTMENT CONSTRAINT: app code has no setTimeout (SES globals = {console}).
// v1 used setTimeout for debounce + walk yielding; here the walk yields
// naturally at each `await vfsList` (a promise across the membrane), and a
// monotonic token cancels a stale walk — so a fast typist's overlapping walks
// resolve correctly without a debounce timer. The walk is capped + depth-bounded
// so a search at "/" can't blow up the UI.
import { createSignal, Box, Input, Icon, Text } from "pc-ui";
import type { WidgetTree } from "pc-ui";
import { list as vfsList } from "pc-os/vfs";

// Local twins of Solid's Accessor/Setter — the vendored solid.mjs ships no
// .d.ts, so the re-exported `createSignal` types its result as an untyped
// `[read, write]`-shaped array of `(any) => any`. `signal<T>` is a single typed
// seam over that boundary: it binds the two array slots into declared
// accessor/setter signatures (an assignment, not an assertion — an untyped
// host function is soundly assignable into a typed function variable), so the
// accessors downstream (`open()`, `results()`) yield real types instead of
// `any` — which is what the old `as boolean` / `as FsEntry[]` casts laundered.
type Accessor<T> = () => T;
type Setter<T> = (v: T) => void;
function signal<T>(initial: T): [Accessor<T>, Setter<T>] {
  const pair = createSignal(initial);
  const read: Accessor<T> = pair[0];
  const write: Setter<T> = pair[1];
  return [read, write];
}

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
  const [open, setOpen] = signal<boolean>(false);
  const [results, setResults] = signal<FsEntry[] | null>(null);
  const [countText, setCountText] = signal<string>("");
  let token = 0;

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
    setOpen(false);
    setResults(null);
    setCountText("");
  };

  const render = (): WidgetTree => {
    if (!open()) return null;
    const closeBtn = Box({
      role: "button",
      tabIndex: 0,
      style: CLOSE_STYLE,
      onClick: () => close(),
      children: Icon({ name: "px-close", size: 14 }),
    });
    closeBtn.attrs = { ...closeBtn.attrs, "aria-label": "Close find", "data-find-close": "" };
    const input = Input({
      type: "search",
      placeholder: "Find",
      autofocus: true,
      style: INPUT_STYLE,
      onInput: (v: string) => void runSearch(v),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
      },
    });
    input.attrs = { ...input.attrs, "data-find-input": "" };
    const bar = Box({
      style: BAR_STYLE,
      children: [
        Icon({ name: "px-search", size: 14, style: { flex: "0 0 auto", color: "rgb(var(--c-fg) / 0.6)" } }),
        input,
        Text({ style: COUNT_STYLE, children: countText() }),
        closeBtn,
      ],
    });
    bar.attrs = { ...bar.attrs, "data-find-bar": "" };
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
