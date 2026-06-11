// debug.mjs — browser-console + wasm-trap capture for the headless harness
// (issue #129). The breakthrough on the musl set*id "Aiee" panic was the page
// console's `RuntimeError: function signature mismatch` stack naming the
// syscall thunk — information none of the guest-transcript checks can see.
// This makes that capture standard instead of ad hoc:
//
//   - always: on any non-noise [pageerror], print the FULL error stack (wasm
//     frames included) plus the tail of recent browser-console messages —
//     turning a silent kernel trap into a named function in one run.
//   - DEBUG=1: additionally stream every browser-console message live.
//
// Usage: `installDebugCapture(page, "smoke")` right after `newPage()`.
const NOISE = /host glue|secondary cpu/i;
const TAIL = 40;

export function installDebugCapture(page, label) {
  const live = process.env.DEBUG === "1";
  const recent = [];
  page.on("console", (m) => {
    const line = `[console:${m.type()}] ${m.text()}`;
    if (live) console.log(`[${label}] ${line}`);
    recent.push(line);
    if (recent.length > TAIL) recent.shift();
  });
  page.on("pageerror", (e) => {
    const msg = String((e && (e.stack || e.message)) || e);
    if (NOISE.test(msg) && !live) return;
    console.log(`[${label}] [pageerror] ${msg}`);
    if (recent.length && !live) {
      console.log(`[${label}] browser-console tail at trap:`);
      for (const l of recent) console.log(`[${label}]   ${l}`);
    }
  });
}
