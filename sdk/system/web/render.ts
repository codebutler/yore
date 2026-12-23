// PHP-style page renderer. A page body may contain script tags in two
// forms, both run through the shared Wren VM (sdk/wren/index.js) with their
// output substituted in place (so a requester receives rendered content,
// never the script source):
//   <?wren … ?>   a full statement block; emit with System.print / write
//   <?= expr ?>   short echo — substitutes (expr).toString, like PHP's <?=
//
// All of a page's blocks run in ONE VM in document order and share top-level
// scope, so a value computed in a <?wren ?> block can be echoed by a <?= … ?>
// further down — the usual "compute up top, print inline below" PHP shape.
//
// What a page script can do, and nothing more:
//   • read request info        — Req.path, Req.method, Req.query("k"),
//                                Req.post("k") (form fields on a POST),
//                                Req.signed / signer / screenName / signature /
//                                signedAt (host-verified POST identity),
//                                Req.markdown(text) (safe Markdown text)
//   • read/write a sandbox KV  — Store.get("k") / Store.set("k", v),
//                                backed by sdk/system/web/storage.js (NOT the
//                                VFS — a script physically cannot write an
//                                arbitrary file)
//   • print output             — System.print / System.write (becomes the page)
//   • debug log                 — Console.log("…"), a side channel that does
//                                NOT touch the page (Spin shows it; a
//                                served page logs to the host console)
// The Slide app's side-effecting host methods (openUrl / openFile / answer /
// wait / goTo / beep) aren't bound here at all — net-web only registers the
// `log` method — so a remote page can't pop dialogs, open files, or navigate.
//
// Request/store data is handed to the script as code-point arrays decoded
// at runtime (Wren forbids a literal '%' in a string literal — it's always
// interpolation — so building literals from untrusted text is unsafe; the
// code-point path sidesteps lexing entirely and can't smuggle in `%(…)`
// interpolation). Store.set writes ride back out through a print-sentinel
// the host strips.
//
// Shared by host.js (serving peers) and Surf (previewing your own pages),
// so the hit counter ticks identically whether you or a visitor loads it.

import { kvSnapshot, kvSet } from "./storage.ts";
import { wrenStrExpr, wrenKeysVals } from "./internal/wren-encode.ts";
import type { PostSignature } from "./post-signature.ts";
import { postDebug } from "./post-signature.ts";

export interface WrenPageVm {
  interpret(source: string): Promise<unknown>;
  dispose(): Promise<void>;
}

export type WrenPageVmFactory = (opts: {
  write: (text: string) => void;
  methods: Record<string, (arg: string, oneWay?: boolean) => unknown>;
  onError: (type: number, mod: string, line: number, message: string) => void;
}) => Promise<WrenPageVm>;

let vmFactory: WrenPageVmFactory | null = null;

/** Register the Wren VM factory used to render scripted web pages (wired by the shell). */
export function registerPageVmFactory(factory: WrenPageVmFactory): void {
  vmFactory = factory;
}

// Either tag form. Group 1 is the marker ("=" for short echo, "wren" for a
// full block); group 2 is the body. The echo form's body is an expression
// wrapped in a System.write at scan time (see renderScripted).
const BLOCK_RE = /<\?(=|wren\b)([\s\S]*?)\?>/g;

// Separator control chars (RS / US) used to smuggle Store.set() back out
// through the one channel a script has — System.write. Built via char
// codes so no raw control byte ever lands in this source file; they never
// occur in real page text, so parsing them out of script output is safe.
const RS = String.fromCharCode(30);
const US = String.fromCharCode(31);
const SET_RE = new RegExp(RS + "S" + US + "([^" + US + "]*)" + US + "([\\s\\S]*?)" + RS, "g");

function markdownText(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+.!|<>\r\n]/g, (ch) =>
    ch === "\r" || ch === "\n" ? " " : "\\" + ch,
  );
}

export function hasScript(body: string) {
  return typeof body === "string" && /<\?(=|wren\b)/.test(body);
}

// Class defs are static + safe; only the prime() lines (built below) carry
// data, and only as code-point lists. Store.set writes the RS/US-delimited
// sentinel that SET_RE parses back out of the output.
const RUNTIME = `
class Dec {
  static s(codes) {
    var out = ""
    for (c in codes) { out = out + String.fromCodePoint(c) }
    return out
  }
}
class Store {
  static prime(keys, vals) {
    __m = {}
    for (i in 0...keys.count) { __m[keys[i]] = vals[i] }
  }
  static get(k) { (__m && __m.containsKey(k)) ? __m[k] : null }
  static set(k, v) {
    if (!__m) { __m = {} }
    __m[k] = v
    System.write("${RS}S${US}" + k.toString + "${US}" + v.toString + "${RS}")
  }
}
class Req {
  static prime(p, mth, qk, qv, bk, bv, who, name, sig, at, proof) {
    __p = p
    __m = mth
    __q = {}
    for (i in 0...qk.count) { __q[qk[i]] = qv[i] }
    __b = {}
    for (i in 0...bk.count) { __b[bk[i]] = bv[i] }
    __who = who
    __name = name
    __sig = sig
    __at = at
    __proof = proof
  }
  static path { __p }
  static method { __m }
  static query { __q }
  static query(k) { (__q && __q.containsKey(k)) ? __q[k] : null }
  static post { __b }
  static post(k) { (__b && __b.containsKey(k)) ? __b[k] : null }
  static signed { __who != "" }
  static signer { __who }
  static screenName { __name }
  static signature { __sig }
  static signedAt { __at }
  static proof { __proof }
  static markdown(value) { Host.call("markdown", value.toString) }
}
class Console {
  static log(x) { Host.call("log", x.toString) }
}
`;

// Request/render context a page script sees. Shared by host.ts (serving
// peers — path/query/method/post only) and Spin's preview render (adds
// preview/storeOverlay/onError/onLog — see apps/spin/store.ts).
export interface RenderCtx {
  path?: string;
  query?: Record<string, string>;
  method?: string;
  post?: Record<string, string>;
  /** Already verified by the receiving host, never copied from form fields. */
  signer?: PostSignature | null;
  preview?: boolean;
  storeOverlay?: Map<string, unknown>;
  onError?: (e: { type: number; line: number; message: string }) => void;
  onLog?: (message: string) => void;
}

// Renders are serialized through this tail so a script's read-modify-write
// of the Store is atomic: each render snapshots the store, mutates it, and
// flushes its writes before the next render snapshots. Without this, two
// concurrent POSTs (e.g. two peers signing the guestbook at once) would
// both read the pre-write snapshot and the later write would clobber the
// earlier — a lost update. Static pages (no script) skip the queue.
let renderTail = Promise.resolve();

// Render a page body to its served form. Returns the body unchanged (no
// VM load) when there are no script blocks — static pages pay nothing.
// ctx: { path, query, method, post, preview, storeOverlay, onError, onLog }.
//   preview: true       — scripts run, but Store.set writes are NOT flushed to
//                         the real IDB (so Spin's live pane doesn't tick the
//                         hit counter on every keystroke). If a storeOverlay
//                         Map is also supplied, writes accumulate there
//                         instead, so a previewed POST appears on the next
//                         render.
//   storeOverlay: Map?  — when supplied, reads come FROM this map (not the
//                         real IDB), and preview writes go INTO it. Spin uses
//                         this to back a "Preview store" sandbox that the
//                         page round-trips against without touching the live
//                         data. Omit to read/write the real IDB.
// `onError({ type, line, message })` is called per script error (line mapped
// to the page); `onLog(message)` per Console.log(…) — Spin's console uses
// both. Without them, errors/logs fall back to the browser console.
export function renderPage(body: string, ctx: RenderCtx = {}): Promise<string> {
  if (!hasScript(body)) return Promise.resolve(body);
  const run = renderTail.then(() => renderScripted(body, ctx));
  // The tail is a sequencing gate only — discard the value and swallow
  // rejections so a failed page never wedges the queue for the next request.
  renderTail = run.then(
    () => {},
    () => {},
  );
  return run;
}

/** What a site's visitors can have it keep, in characters. Every page is given
 *  all of it. */
const STORE_MAX = 1_000_000;

/** Whether `writes` would make a full store fuller. */
function overfills(
  store: Readonly<Record<string, unknown>>,
  writes: readonly [string, string][],
): boolean {
  const size = (all: Iterable<readonly [string, unknown]>) => {
    let sum = 0;
    for (const [key, value] of all) sum += key.length + String(value).length;
    return sum;
  };
  const before = new Map(Object.entries(store));
  const after = size(new Map([...before, ...writes]));
  return after > STORE_MAX && after > size(before);
}

async function renderScripted(body: string, ctx: RenderCtx): Promise<string> {
  // Reads: from the supplied overlay if any (Spin's "Preview store"), else
  // straight from the real IDB. Writes are routed below.
  const store = ctx.storeOverlay
    ? Object.fromEntries(ctx.storeOverlay)
    : await kvSnapshot().catch(() => ({}));
  const kv = wrenKeysVals(store);
  const q = wrenKeysVals(ctx.query || {});
  const b = wrenKeysVals(ctx.post || {});
  postDebug("render", {
    method: ctx.method,
    fieldSizes: Object.entries(ctx.post || {}).map(([name, value]) => [name, value.length]),
    signer: ctx.signer?.pubkey || null,
  });

  // Split the body into literal text segments and the script blocks between
  // them. `segments` has one more entry than `codes`: text, block, …, text,
  // so block i's output slots between segment i and segment i+1.
  const segments = [];
  const codes = [];
  const startLines = []; // page line where each block's code begins (for errors)
  BLOCK_RE.lastIndex = 0;
  let m;
  let last = 0;
  while ((m = BLOCK_RE.exec(body)) !== null) {
    segments.push(body.slice(last, m.index));
    // <?= expr ?> echoes the expression's string form; <?wren … ?> runs verbatim.
    const marker = m[1],
      expression = m[2];
    if (marker === undefined || expression === undefined)
      throw new Error("Web template parser returned an incomplete block");
    codes.push(marker === "=" ? `System.write((${expression}).toString)` : expression);
    // The body starts after "<?" + marker ("=" or "wren"); count newlines up to
    // there so a script error can be reported at its real line in the page.
    const bodyStart = m.index + 2 + marker.length;
    startLines.push(1 + (body.slice(0, bodyStart).match(/\n/g) || []).length);
    last = BLOCK_RE.lastIndex;
  }
  const rest = body.slice(last);
  // Its source would be on the page.
  if (hasScript(rest)) {
    const line = body.slice(0, last + rest.search(/<\?(=|wren\b)/)).split("\n").length;
    const message = "a script without its ?>";
    ctx.onError?.({ type: 0, line, message });
    throw new Error(`Line ${String(line)}: ${message}`);
  }
  segments.push(rest);

  // A fresh, isolated VM for this one request, torn down when the page is
  // done. Define the runtime (Dec/Store/Req) and prime the request + store
  // snapshot once; then interpret each block into the SAME VM, so a `var`
  // from a block up top is in scope for a <?= … ?> below. Each block's output
  // is captured on its own — no separators, no merged stream.
  let buf = "";
  let base = 0; // page line where the block now running starts (0 = prelude)
  const outputs = [];
  if (!vmFactory) {
    throw new Error("Page scripts do not run in this program");
  }
  const vm = await vmFactory({
    write: (t) => {
      buf += t;
    },
    methods: {
      markdown: (value) => markdownText(value),
      // Console.log(x) — a debug channel separate from System.write (which
      // builds the page). Surfaced in Spin's console; on a served page it
      // just goes to the host's browser console.
      log: (msg) => {
        if (ctx.onLog) ctx.onLog(msg);
        else console.log("[net-web/page]", msg);
      },
    },
    onError: (type, mod, line, message) => {
      console.warn("[net-web/wren]", `${mod || "main"}:${String(line)}`, message);
      // Map the block-local line back to the page line for the caller (e.g.
      // Spin's error console). Prelude errors (base 0) report as-is.
      if (ctx.onError) {
        const pageLine = base > 0 && line > 0 ? base + (line - 1) : line;
        ctx.onError({ type, line: pageLine, message });
      }
    },
  });
  try {
    await vm.interpret(
      RUNTIME +
        `\nStore.prime(${kv.keys}, ${kv.vals})` +
        `\nReq.prime(${wrenStrExpr(ctx.path || "/")}, ${wrenStrExpr(ctx.method || "GET")}, ${q.keys}, ${q.vals}, ${b.keys}, ${b.vals}, ${wrenStrExpr(ctx.signer?.pubkey || "")}, ${wrenStrExpr(ctx.signer?.screenName || "")}, ${wrenStrExpr(ctx.signer?.signature || "")}, ${wrenStrExpr(ctx.signer?.time || "")}, ${wrenStrExpr(ctx.signer?.proof ? JSON.stringify(ctx.signer.proof) : "")})\n`,
    );
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      const startLine = startLines[i];
      if (code === undefined || startLine === undefined)
        throw new Error(`Web template block ${String(i)} is incomplete`);
      buf = "";
      base = startLine;
      await vm.interpret(code);
      outputs.push(buf);
    }
  } finally {
    // A script's own mistakes are reported (onError) and the page goes on. What
    // throws here is the end of the VM, and of the page.
    void vm.dispose().catch((error: unknown) => {
      console.warn("[net-web] page script disposal failed:", error);
    });
  }

  // Store.set rides out through the RS/US sentinel; strip those from each
  // block's output (always — so the rendered page is clean), and splice the
  // rest between the literal segments. The writes are persisted below, unless
  // this is a preview.
  const writes: [string, string][] = [];
  let result = "";
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === undefined) throw new Error(`Web template segment ${String(i)} is missing`);
    result += segment;
    if (i < outputs.length) {
      const output = outputs[i];
      if (output === undefined) throw new Error(`Web template output ${String(i)} is missing`);
      result += output.replace(SET_RE, (_match: string, k: string, v: string) => {
        writes.push([k, v]);
        return "";
      });
    }
  }
  // Persist writes. Three cases (the in-VM Store.set already updated the
  // rendered output above, so this only decides where the value is *kept*):
  //   preview + overlay → into the overlay map (visible to the next render)
  //   preview, no overlay → discarded (Spin's old sandboxed behavior)
  //   non-preview → flush to the real IDB
  if (!ctx.preview && writes.length && overfills(store, writes)) {
    const full = "The site's store is full";
    // Who sends something in is told that it is not kept; who reads still can.
    if (ctx.method === "POST") throw new Error(full);
    console.warn("[net-web] not kept:", full);
    writes.length = 0;
  }
  for (const [k, raw] of writes) {
    const n = Number(raw);
    const val = raw !== "" && !Number.isNaN(n) && String(n) === raw ? n : raw;
    if (ctx.preview) {
      if (ctx.storeOverlay) ctx.storeOverlay.set(k, val);
    } else {
      try {
        await kvSet(k, val);
      } catch (e) {
        console.warn("[net-web] kvSet failed:", e);
      }
    }
  }
  postDebug("render-complete", { method: ctx.method, writes: writes.map(([k]) => k) });
  return result;
}
