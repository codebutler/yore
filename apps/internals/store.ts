// store.ts — Internals' pure data/model layer: formatting helpers, the
// registry (localStorage) key-tree builder, and bus/network log filtering.
// Zero imports of live service modules (app-registry/vfs/bus/network) — those
// pull in DOM-touching transitive deps (sdk/system/keyboard.js et al.) that can't
// load headless, so the registry/catalog/vfs row builders that DO need them
// live in catalog.ts instead. This file stays a dependency-light leaf module,
// importable and bun-tested with no DOM.

export interface AppManifest {
  label?: string;
  icon?: string | null;
  kind?: string;
  category?: string;
  opens?: string[];
  scheme?: string | string[];
  schemes?: string | string[];
}

// Display payloads are deliberately opaque: preserve native String conversion
// hooks and the ordinary object fallback when JSON cannot represent a value.
// JSON.stringify returns undefined for functions and symbols, as well as
// undefined itself; its standard-library overload omits that possibility.
function serializePayload(value: unknown, spacing?: number): string | undefined {
  return JSON.stringify(value, null, spacing);
}

function displayText(value: unknown): string {
  return String(value);
}

// ── Formatting helpers ───────────────────────────────────────────────────

export function formatTs(ms: number): string {
  return (Math.floor(ms) / 1000).toFixed(2).padStart(8, " ");
}

export function previewPayload(payload: unknown): string {
  if (payload === undefined) return "";
  if (payload === null) return "null";
  if (typeof payload === "string") return JSON.stringify(payload);
  if (typeof payload === "number" || typeof payload === "boolean") return displayText(payload);
  if (typeof payload === "object" && "tagName" in payload) {
    const el = payload as { tagName: unknown; getAttribute?: (n: string) => string | null };
    const tag = displayText(el.tagName).toLowerCase();
    const id = el.getAttribute?.("app") || el.getAttribute?.("name") || "";
    return `<${tag}${id ? " " + id : ""}>`;
  }
  try {
    const s = serializePayload(payload);
    return s && s.length > 120 ? s.slice(0, 117) + "…" : (s ?? "");
  } catch {
    return "[unserializable]";
  }
}

export function formatPayload(payload: unknown): string {
  if (payload === undefined) return "(no payload)";
  if (payload && typeof payload === "object" && "outerHTML" in payload) {
    return displayText((payload as { outerHTML: unknown }).outerHTML).slice(0, 400);
  }
  try {
    return serializePayload(payload, 2) ?? displayText(payload);
  } catch {
    return displayText(payload);
  }
}

export function formatBytes(n: number): string {
  if (!n) return "0 B";
  if (n < 1024) return String(n) + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

export function formatAgo(ts: number, now: number): string {
  const dt = now - ts;
  if (dt < 60_000) return String(Math.floor(dt / 1000)) + "s ago";
  if (dt < 3_600_000) return String(Math.floor(dt / 60_000)) + "m ago";
  return String(Math.floor(dt / 3_600_000)) + "h ago";
}

export function shortPeer(p: unknown): string {
  if (p == null) return "?";
  if (Array.isArray(p)) return p.map(shortPeer).join(", ");
  const s = displayText(p);
  return s.length > 10 ? s.slice(0, 6) + "…" + s.slice(-2) : s;
}

// ── App-manifest cross-references (pure over a given AppManifest) ────────

export function explicitSchemes(app: AppManifest): string {
  const out: string[] = [];
  if (app.scheme) out.push(...([] as string[]).concat(app.scheme));
  if (app.schemes) out.push(...([] as string[]).concat(app.schemes));
  return out.join(", ");
}

export function schemeIsExplicit(app: AppManifest | undefined, scheme: string): boolean {
  if (!app) return false;
  const decls = ([] as string[]).concat(app.scheme || [], app.schemes || []);
  return decls.includes(scheme);
}

// ── Registry (localStorage) key tree ─────────────────────────────────────
//
// Pure tree-shaping over a plain key list (the actual localStorage read
// lives in sys-driver.ts — this only ever sees the array it's handed).

export interface RegTreeNode {
  branches: Map<string, RegTreeNode>;
  leaves: string[];
}

export function pickSep(s: string): string | null {
  if (s.includes(".")) return ".";
  if (s.includes(":")) return ":";
  if (s.includes("/")) return "/";
  return null;
}

export function buildRegTree(keys: string[]): RegTreeNode {
  return buildRegTreeFromItems(keys.map((k) => ({ fullKey: k, remainder: k })));
}

function buildRegTreeFromItems(items: Array<{ fullKey: string; remainder: string }>): RegTreeNode {
  const node: RegTreeNode = { branches: new Map(), leaves: [] };
  const groups = new Map<string, Array<{ fullKey: string; remainder: string }>>();
  for (const it of items) {
    const sep = pickSep(it.remainder);
    if (!sep) {
      node.leaves.push(it.fullKey);
      continue;
    }
    const idx = it.remainder.indexOf(sep);
    const head = it.remainder.slice(0, idx);
    const tail = it.remainder.slice(idx + 1);
    let group = groups.get(head);
    if (!group) {
      group = [];
      groups.set(head, group);
    }
    group.push({ fullKey: it.fullKey, remainder: tail });
  }
  for (const [name, group] of [...groups.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    node.branches.set(name, buildRegTreeFromItems(group));
  }
  node.leaves.sort();
  return node;
}

export function regLeafCount(node: RegTreeNode): number {
  let n = node.leaves.length;
  for (const b of node.branches.values()) n += regLeafCount(b);
  return n;
}

function collectRegLeaves(node: RegTreeNode, out: string[]): void {
  for (const l of node.leaves) out.push(l);
  for (const b of node.branches.values()) collectRegLeaves(b, out);
}

export function regLeavesUnder(root: RegTreeNode, branchPath: string | null): string[] {
  const out: string[] = [];
  if (!branchPath) {
    collectRegLeaves(root, out);
    return out.sort();
  }
  let cur: RegTreeNode | undefined = root;
  for (const seg of branchPath.split("|")) {
    cur = cur.branches.get(seg);
    if (!cur) return [];
  }
  collectRegLeaves(cur, out);
  return out.sort();
}

// Matches the toolkit's TreeNode shape (sdk/gui/toolkit.ts) so the view can
// hand this straight to TreeView.nodes().
export interface RegTreeViewNode {
  id: string;
  label: string;
  count?: number;
  children?: RegTreeViewNode[];
}
export function toTreeViewNodes(node: RegTreeNode, pathId: string): RegTreeViewNode[] {
  const out: RegTreeViewNode[] = [];
  for (const [name, child] of node.branches) {
    const childPath = pathId ? `${pathId}|${name}` : name;
    out.push({
      id: childPath,
      label: name,
      count: regLeafCount(child),
      children: toTreeViewNodes(child, childPath),
    });
  }
  for (const leafKey of node.leaves) {
    out.push({ id: leafKey, label: displayLeafLabel(leafKey, pathId) });
  }
  return out;
}

export function displayLeafLabel(fullKey: string, branchPathId: string): string {
  if (!branchPathId) return fullKey;
  let s = fullKey;
  for (const seg of branchPathId.split("|")) {
    const idx = s.indexOf(seg);
    if (idx !== 0) break;
    s = s.slice(seg.length);
    if (s[0] === "." || s[0] === ":" || s[0] === "/") s = s.slice(1);
  }
  return s || fullKey;
}

export function ancestorPathIds(key: string): string[] {
  const out: string[] = [];
  let remainder = key;
  let pathId = "";
  for (;;) {
    const sep = pickSep(remainder);
    if (!sep) break;
    const idx = remainder.indexOf(sep);
    const head = remainder.slice(0, idx);
    pathId = pathId ? `${pathId}|${head}` : head;
    out.push(pathId);
    remainder = remainder.slice(idx + 1);
  }
  return out;
}

/** One crumb of the registry's address field (the toolkit's AddressCrumb). */
export interface RegCrumb {
  readonly label: string;
  /** The branch a press selects; none for what is selected. */
  readonly address?: string;
}

/** The address field's crumbs for a selection: each branch, then the key. */
export function regCrumbs(
  selection: { kind: "leaf"; key: string } | { kind: "branch"; path: string },
): RegCrumb[] {
  const branches =
    selection.kind === "branch"
      ? selection.path.split("|").map((_, i, parts) => parts.slice(0, i + 1).join("|"))
      : ancestorPathIds(selection.key);
  const crumbs: RegCrumb[] = branches.map((path) => ({
    label: path.slice(path.lastIndexOf("|") + 1),
    address: path,
  }));
  if (selection.kind === "leaf") {
    crumbs.push({ label: displayLeafLabel(selection.key, branches.at(-1) ?? "") });
  } else {
    const last = crumbs.pop();
    if (last) crumbs.push({ label: last.label });
  }
  return crumbs;
}

const MAX_KEY_SUGGESTIONS = 8;

/** Keys that hold what is typed, those starting with it first. */
export function regKeySuggestions(keys: readonly string[], text: string): string[] {
  const query = text.trim().toLowerCase();
  if (!query) return [];
  const starts = keys.filter((key) => key.toLowerCase().startsWith(query));
  const holds = keys.filter(
    (key) => !key.toLowerCase().startsWith(query) && key.toLowerCase().includes(query),
  );
  return [...starts, ...holds].slice(0, MAX_KEY_SUGGESTIONS);
}

export const REGISTRY_LARGE_THRESHOLD = 50 * 1024;

/** The read-only detail panel's text for a registry value: a placeholder for
 *  large values (avoid pretty-printing megabytes of JSON on every render),
 *  otherwise pretty-printed JSON when the value parses as JSON, else raw. */
export function registryValuePreview(raw: string): string {
  if (raw.length > REGISTRY_LARGE_THRESHOLD) {
    return `(large value — ${raw.length.toLocaleString()} chars; click Edit to inspect)`;
  }
  const parsed = tryParseJson(raw);
  return parsed !== undefined ? JSON.stringify(parsed, null, 2) : raw;
}

/** The code editor's language for a registry value: JSON when it parses. */
export function registryValueLanguage(raw: string): "json" | null {
  return tryParseJson(raw) !== undefined ? "json" : null;
}

/** Fold regions of a JSON text: every object or array that spans more than
 *  one line (1-based; strings are skipped, so a brace inside one is text). */
export function jsonFoldRanges(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const open: number[] = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") line++;
    else if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "\n") line++;
      }
    } else if (ch === "{" || ch === "[") open.push(line);
    else if ((ch === "}" || ch === "]") && open.length) {
      const from = open.pop();
      if (from !== undefined && line > from) out.push({ from, to: line });
    }
  }
  return out.sort((a, b) => a.from - b.from || b.to - a.to);
}

export function tryParseJson(s: string): unknown {
  if (typeof s !== "string") return undefined;
  const t = s.trim();
  if (!t) return undefined;
  const first = t[0];
  if (
    first !== "{" &&
    first !== "[" &&
    first !== '"' &&
    !(t === "true" || t === "false" || t === "null") &&
    !/^-?\d/.test(t)
  )
    return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

// ── Performance sampling — pure bucketing math ────────────────────────────
//
// The Performance tab drives a rAF loop + 500ms bucket commits
// (worst-case-per-bucket, so brief spikes stay visible). The loop itself
// (requestAnimationFrame, performance.now, PerformanceObserver) is a
// platform API the no-DOM gate blocks, so it lives in sys-driver.ts; this
// class only does the pure ring-buffer bookkeeping, driven by plain numbers
// the driver hands it.

export const PERF_FRAME_BUF = 120;
export const PERF_BUCKET_MS = 500;

export interface PerfSample {
  frames: Float32Array;
  memHist: Float32Array;
  frameIdx: number;
  frameCount: number;
  shownFrameTime: number;
  shownHeapPct: number;
}

export interface PerfNumbers {
  lastFrame: number;
  fps: number;
  peak: number;
  cores: number;
  longTaskCount: number;
  heap: { used: number; total: number; limit: number } | null;
  deviceMemory: number | null;
}

export class PerfBucketTracker {
  private frames = new Float32Array(PERF_FRAME_BUF);
  private memHist = new Float32Array(PERF_FRAME_BUF);
  private frameIdx = 0;
  private frameCount = 0;
  private bucketMax = 0;
  private lastFrame = 0;

  /** Record one rAF tick's frame delta (ms); tracks the bucket's running max. */
  recordFrame(dt: number): void {
    this.lastFrame = dt;
    if (dt > this.bucketMax) this.bucketMax = dt;
  }

  get lastFrameMs(): number {
    return this.lastFrame;
  }

  /** Commit the current bucket (worst-case-per-bucket) with the given heap
   *  fraction, resetting the running max, and return the sample to publish. */
  commitBucket(heapPct: number): PerfSample {
    this.frames[this.frameIdx] = this.bucketMax;
    this.memHist[this.frameIdx] = heapPct;
    this.frameIdx = (this.frameIdx + 1) % PERF_FRAME_BUF;
    this.frameCount++;
    this.bucketMax = 0;
    return {
      frames: this.frames.slice(),
      memHist: this.memHist.slice(),
      frameIdx: this.frameIdx,
      frameCount: this.frameCount,
      shownFrameTime: this.frames[(this.frameIdx - 1 + PERF_FRAME_BUF) % PERF_FRAME_BUF] ?? 0,
      shownHeapPct: heapPct,
    };
  }

  /** 60s peak frame time across the committed buckets. */
  peak(): number {
    let peak = 0;
    for (let i = 0; i < this.frameCount && i < PERF_FRAME_BUF; i++) {
      const frame = this.frames[i];
      if (frame !== undefined && frame > peak) peak = frame;
    }
    return peak;
  }
}

// ── Bus / Network log filtering ───────────────────────────────────────────

export interface BusLogEvent {
  id: number;
  ts: number;
  topic: string;
  payload: unknown;
  kind: "signal" | "property";
}
export function busEventMatchesFilter(evt: BusLogEvent, filterText: string): boolean {
  return !filterText || evt.topic.toLowerCase().includes(filterText);
}

export interface NetLogEvent {
  id?: number;
  ts: number;
  direction: "tx" | "rx";
  action: string;
  target?: unknown;
  peerId?: unknown;
  size: number;
  roomId?: string;
  payload?: unknown;
}
export function netEventMatchesFilter(evt: NetLogEvent, filterText: string): boolean {
  if (!filterText) return true;
  const f = filterText;
  if (evt.action && evt.action.toLowerCase().includes(f)) return true;
  if (evt.roomId && evt.roomId.toLowerCase().includes(f)) return true;
  if (evt.peerId && displayText(evt.peerId).toLowerCase().includes(f)) return true;
  if (evt.direction === f) return true;
  return false;
}

export interface NetBreakdownRow {
  action: string;
  tx: number;
  rx: number;
  txBytes: number;
  rxBytes: number;
}
export function netBreakdownRows(log: ReadonlyArray<NetLogEvent>): NetBreakdownRow[] {
  const byAction = new Map<string, NetBreakdownRow>();
  for (const m of log) {
    const k = m.action || "(none)";
    let r = byAction.get(k);
    if (!r) {
      r = { action: k, tx: 0, rx: 0, txBytes: 0, rxBytes: 0 };
      byAction.set(k, r);
    }
    if (m.direction === "tx") {
      r.tx++;
      r.txBytes += m.size;
    } else {
      r.rx++;
      r.rxBytes += m.size;
    }
  }
  return [...byAction.values()].sort((a, b) => b.tx + b.rx - (a.tx + a.rx));
}
