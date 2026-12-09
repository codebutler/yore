#!/usr/bin/env node
// Post-build codemod for PumpkinOS's Emscripten ES6 glue (pumpkin.mjs).
//
// Under MODULARIZE + EXPORT_ES6, the glue internals live inside the factory
// closure, so shadow-DOM/worker canvas resolution and pthread callback safety
// are baked into the emitted JS (same pattern as vendor/executor/patch-glue.mjs).
//
// Idempotent: running twice is a no-op. Exits non-zero if any expected pattern
// is missing so a future Emscripten upgrade fails loudly.

import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2] ?? new URL("./pumpkin.mjs", import.meta.url).pathname;
let src = readFileSync(file, "utf8");
let failed = false;

function replace(name, from, to) {
  if (src.includes(to)) {
    console.log(`patch-glue: ${name} already applied`);
    return;
  }
  if (!src.includes(from)) {
    console.error(`patch-glue: PATTERN NOT FOUND for ${name} — glue shape changed`);
    failed = true;
    return;
  }
  src = src.split(from).join(to);
  console.log(`patch-glue: applied ${name}`);
}

// 1. Canvas lookup — worker hosts pass Module.canvas (an OffscreenCanvas)
//    with no DOM querySelector match; route '#canvas' / 'canvas' directly to
//    Module['canvas'].
{
  const variants = [
    {
      from: "var findEventTarget=target=>{target=maybeCStringToJsString(target);var domElement=specialHTMLTargets[target]||globalThis.document?.querySelector(target);return domElement};",
      to: "var findEventTarget=target=>{target=maybeCStringToJsString(target);if((target==='#canvas'||target==='canvas')&&Module['canvas'])return Module['canvas'];var domElement=specialHTMLTargets[target]||globalThis.document?.querySelector(target);return domElement};",
    },
    {
      from: 'var findEventTarget=target=>{target=maybeCStringToJsString(target);var domElement=specialHTMLTargets[target]||(typeof document!="undefined"?document.querySelector(target):null);return domElement};',
      to: 'var findEventTarget=target=>{target=maybeCStringToJsString(target);if((target==="#canvas"||target==="canvas")&&Module["canvas"])return Module["canvas"];var domElement=specialHTMLTargets[target]||(typeof document!="undefined"?document.querySelector(target):null);return domElement};',
    },
  ];
  const already = variants.some((v) => src.includes(v.to));
  if (already) {
    console.log("patch-glue: canvas lookup already applied");
  } else {
    const hit = variants.find((v) => src.includes(v.from));
    if (!hit) {
      console.error("patch-glue: PATTERN NOT FOUND for canvas lookup — glue shape changed");
      failed = true;
    } else {
      src = src.split(hit.from).join(hit.to);
      console.log("patch-glue: applied canvas lookup");
    }
  }
}

// 2. Guard proxied event callbacks on targetThread still existing in
//    PThread.pthreads so teardown never asserts on a dead thread.
replace(
  "proxy-to-dead-thread guard",
  "if(targetThread)__emscripten_run_callback_on_thread(",
  "if(targetThread&&PThread.pthreads[targetThread])__emscripten_run_callback_on_thread(",
);

// 3. Forward quit_ to Module['onExit'] while preserving unwind throw.
replace(
  "onExit hook",
  "var quit_=(status,toThrow)=>{throw toThrow};",
  "var quit_=(status,toThrow)=>{try{Module['onExit']?.(status)}catch(e){}throw toThrow};",
);

// 4. Emscripten 7's ___syscall_poll switched to doPollAsync (which returns a
//    Promise and schedules proxied completion on a microtask). When a pthread
//    holds PumpkinOS's global mutex across poll() while the main worker's
//    EventLoop iteration tries to acquire that mutex and yields, microtask
//    completion deadlocks. Force synchronous polling and synchronous proxied
//    completion for non-Promise results.
replace(
  "synchronous proxied poll",
  "if(!sync)return doPollAsync(fds,nfds,timeout);var count=doPollSync(fds,nfds);",
  "/*sync-poll*/var count=doPollSync(fds,nfds);",
);
replace(
  "sync proxied completion fast-path",
  "if(ctx){Promise.resolve(rtn).then(rtn=>__emscripten_run_js_on_main_thread_done(ctx,ctxArgs,coerceRtn(rtn)));return}",
  'if(ctx){if(rtn&&typeof rtn.then==="function")rtn.then(r=>__emscripten_run_js_on_main_thread_done(ctx,ctxArgs,coerceRtn(r)));else __emscripten_run_js_on_main_thread_done(ctx,ctxArgs,coerceRtn(rtn));return}',
);

// 5. Route stdout/stderr to Module['print'] / Module['printErr'] when provided.
replace(
  "print/printErr hooks",
  "var out=console.log.bind(console);var err=console.error.bind(console);",
  'var out=Module["print"]||console.log.bind(console);var err=Module["printErr"]||console.error.bind(console);',
);

// 6. Shield generated Emscripten glue from TypeScript checkJs.
if (!src.startsWith("// @ts-nocheck")) {
  src = "// @ts-nocheck\n" + src;
  console.log("patch-glue: prepended @ts-nocheck");
}

if (failed) process.exit(1);
writeFileSync(file, src);
