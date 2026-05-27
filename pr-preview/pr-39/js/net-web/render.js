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
//   • print output             — System.print / System.write (becomes the page)
//   • debug log                 — Console.log("…"), a side channel that does
//                                NOT touch the page (Composer shows it; a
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

import { createVM } from "../wren/index.js";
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
class Console {
  static log(x) { Host.call("log", x.toString) }
}
`;

// Renders are serialized through this tail so a script's read-modify-write
// of the Store is atomic: each render snapshots the store, mutates it, and
// flushes its writes before the next render snapshots. Without this, two
// concurrent POSTs (e.g. two peers signing the guestbook at once) would
// both read the pre-write snapshot and the later write would clobber the
// earlier — a lost update. Static pages (no script) skip the queue.
let renderTail = Promise.resolve();

// Render a page body to its served form. Returns the body unchanged (no
// VM load) when there are no script blocks — static pages pay nothing.
// ctx: { path, query, method, post, preview, onError, onLog }. `preview: true`
// runs the scripts but discards their Store.set writes (Composer's live pane),
// so the page renders without the hit counter ticking on every keystroke.
// `onError({ type, line, message })` is called per script error (line mapped
// to the page); `onLog(message)` per Console.log(…) — Composer's console uses
// both. Without them, errors/logs fall back to the browser console.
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
  const kv = wrenKeysVals(store);
  const q = wrenKeysVals(ctx.query || {});
  const b = wrenKeysVals(ctx.post || {});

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
    codes.push(m[1] === "=" ? `System.write((${m[2]}).toString)` : m[2]);
    // The body starts after "<?" + marker ("=" or "wren"); count newlines up to
    // there so a script error can be reported at its real line in the page.
    const bodyStart = m.index + 2 + m[1].length;
    startLines.push(1 + (body.slice(0, bodyStart).match(/\n/g) || []).length);
    last = BLOCK_RE.lastIndex;
  }
  segments.push(body.slice(last));
  if (codes.length === 0) return body;

  // A fresh, isolated VM for this one request, torn down when the page is
  // done. Define the runtime (Dec/Store/Req) and prime the request + store
  // snapshot once; then interpret each block into the SAME VM, so a `var`
  // from a block up top is in scope for a <?= … ?> below. Each block's output
  // is captured on its own — no separators, no merged stream.
  let buf = "";
  let base = 0; // page line where the block now running starts (0 = prelude)
  const outputs = [];
  const vm = await createVM({
    write: (t) => {
      buf += t;
    },
    methods: {
      // Console.log(x) — a debug channel separate from System.write (which
      // builds the page). Surfaced in Composer's console; on a served page it
      // just goes to the host's browser console.
      log: (msg) => {
        if (ctx.onLog) ctx.onLog(msg);
        else console.log("[net-web/page]", msg);
      },
    },
    onError: (type, mod, line, message) => {
      console.warn("[net-web/wren]", (mod || "main") + ":" + line, message);
      // Map the block-local line back to the page line for the caller (e.g.
      // Composer's error console). Prelude errors (base 0) report as-is.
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
        `\nReq.prime(${wrenStrExpr(ctx.path || "/")}, ${wrenStrExpr(ctx.method || "GET")}, ${q.keys}, ${q.vals}, ${b.keys}, ${b.vals})\n`,
    );
    for (let i = 0; i < codes.length; i++) {
      buf = "";
      base = startLines[i];
      await vm.interpret(codes[i]);
      outputs.push(buf);
    }
  } catch (e) {
    console.warn("[net-web] page script failed:", e);
  } finally {
    vm.dispose();
  }

  // Store.set rides out through the RS/US sentinel; strip those from each
  // block's output (always — so the rendered page is clean), and splice the
  // rest between the literal segments. The writes are persisted below, unless
  // this is a preview.
  const writes = [];
  let result = "";
  for (let i = 0; i < segments.length; i++) {
    result += segments[i];
    if (i < outputs.length) {
      result += outputs[i].replace(SET_RE, (_, k, v) => {
        writes.push([k, v]);
        return "";
      });
    }
  }
  // Preview renders (Composer's live pane) must not persist — otherwise the
  // hit counter would tick on every keystroke. The in-VM Store.set already
  // updated the rendered output above; we just don't flush to storage.
  if (!ctx.preview) {
    for (const [k, raw] of writes) {
      const n = Number(raw);
      const val = raw !== "" && !Number.isNaN(n) && String(n) === raw ? n : raw;
      try {
        await kvSet(k, val);
      } catch (e) {
        console.warn("[net-web] kvSet failed:", e);
      }
    }
  }
  return result;
}
