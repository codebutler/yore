// PHP-style page renderer. A page body may contain script tags in two
// forms, both run through the shared Wren VM (js/wren/index.js) with their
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
//                                Req.post("k") (form fields on a POST)
//   • read/write a sandbox KV  — Store.get("k") / Store.set("k", v),
//                                backed by js/net-web/storage.js (NOT the
//                                VFS — a script physically cannot write an
//                                arbitrary file)
//   • print output             — System.print / System.write
// Slide's side-effecting foreign methods (openUrl / openFile / answer /
// wait / goTo / beep) are bound to inert no-ops here, so a remote page
// can't pop dialogs, open files, or navigate on the host.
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

import { runWren } from "../wren/index.js";
import { kvSnapshot, kvSet } from "./storage.js";
import { wrenStrExpr, wrenKeysVals } from "./wren-encode.js";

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

// Group separator — written after each block's output in the single combined
// run so the per-block outputs can be split apart and spliced back between
// the page's literal text segments. Like RS/US, real page text never has it.
const GS = String.fromCharCode(29);

export function hasScript(body) {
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
  static prime(p, mth, qk, qv, bk, bv) {
    __p = p
    __m = mth
    __q = {}
    for (i in 0...qk.count) { __q[qk[i]] = qv[i] }
    __b = {}
    for (i in 0...bk.count) { __b[bk[i]] = bv[i] }
  }
  static path { __p }
  static method { __m }
  static query { __q }
  static query(k) { (__q && __q.containsKey(k)) ? __q[k] : null }
  static post { __b }
  static post(k) { (__b && __b.containsKey(k)) ? __b[k] : null }
}
`;

function inertHost(collect) {
  return {
    goTo() {},
    count() {
      return 0;
    },
    index() {
      return 0;
    },
    beep() {},
    wait() {},
    answer() {},
    openUrl() {},
    openFile() {},
    write(text) {
      collect.out += text;
    },
    error(type, mod, line, message) {
      collect.errors.push({ type, mod, line, message });
      console.warn("[net-web/wren]", mod + ":" + line, message);
    },
  };
}

// Run every block of a page in ONE VM, in document order, so a top block's
// top-level `var`s are visible to later blocks (compute up top, echo with
// <?= … ?> below). Each block's output is terminated by a GS separator so
// the caller can splice the pieces back between the literal text segments.
// Store.set writes ride out through the RS/US sentinel; they're applied to
// the in-memory snapshot (so later reads in the same render see them) and
// persisted. Returns one output string per block, in order.
async function runBlocks(codes, ctx, store) {
  const collect = { out: "", errors: [] };
  const kv = wrenKeysVals(store);
  const q = wrenKeysVals(ctx.query || {});
  const b = wrenKeysVals(ctx.post || {});
  let program =
    RUNTIME +
    `\nStore.prime(${kv.keys}, ${kv.vals})` +
    `\nReq.prime(${wrenStrExpr(ctx.path || "/")}, ${wrenStrExpr(ctx.method || "GET")}, ${q.keys}, ${q.vals}, ${b.keys}, ${b.vals})\n`;
  for (const code of codes) {
    program += "\n" + code + `\nSystem.write("${GS}")\n`;
  }
  await runWren(program, inertHost(collect));

  const writes = [];
  const visible = collect.out.replace(SET_RE, (_, k, v) => {
    writes.push([k, v]);
    return "";
  });
  for (const [k, raw] of writes) {
    const n = Number(raw);
    const val = raw !== "" && !Number.isNaN(n) && String(n) === raw ? n : raw;
    store[k] = val;
    try {
      await kvSet(k, val);
    } catch (e) {
      console.warn("[net-web] kvSet failed:", e);
    }
  }
  return visible.split(GS);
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
// ctx: { path, query, method, post }.
export function renderPage(body, ctx = {}) {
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

async function renderScripted(body, ctx) {
  const store = await kvSnapshot().catch(() => ({}));

  // Split the body into literal text segments and the blocks between them.
  // segments has exactly one more entry than codes: text, block, text, …,
  // text — so block i's output slots between segment i and segment i+1.
  const segments = [];
  const codes = [];
  BLOCK_RE.lastIndex = 0;
  let m;
  let last = 0;
  while ((m = BLOCK_RE.exec(body)) !== null) {
    segments.push(body.slice(last, m.index));
    // <?= expr ?> is sugar for a block that writes the expression's string
    // form; <?wren … ?> runs its body verbatim.
    codes.push(m[1] === "=" ? `System.write((${m[2]}).toString)` : m[2]);
    last = BLOCK_RE.lastIndex;
  }
  segments.push(body.slice(last));
  if (codes.length === 0) return body;

  let outputs;
  try {
    outputs = await runBlocks(codes, ctx, store);
  } catch (e) {
    console.warn("[net-web] page script failed:", e);
    outputs = [];
  }

  let result = "";
  for (let i = 0; i < segments.length; i++) {
    result += segments[i];
    if (i < outputs.length) result += outputs[i];
  }
  return result;
}
