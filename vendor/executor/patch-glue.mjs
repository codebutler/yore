#!/usr/bin/env node
// Post-build codemod for the emscripten glue (executor.mjs).
//
// Under MODULARIZE the glue's internals live in the factory closure, so the
// shadow-DOM fixes must be baked into the emitted JS (same approach as
// vendor/doom/patch-offthread-glue.mjs):
//
//  1. Canvas lookup — SDL resolves the canvas with document.querySelector,
//     which can't see into a cb-window's shadow root. Redirect '#canvas' /
//     'canvas' lookups to the Module.canvas element the app passed in.
//
// Idempotent: running it twice is a no-op (the replacement string no longer
// matches). Exits non-zero if an expected pattern is missing, so a glue-shape
// change in a future emscripten fails the build loudly instead of silently
// shipping a broken canvas lookup.

import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2] ?? new URL("./executor.mjs", import.meta.url).pathname;
let src = readFileSync(file, "utf8");
let failed = false;

function replace(name, from, to) {
    if (!src.includes(from)) {
        if (src.includes(to)) {
            console.log(`patch-glue: ${name} already applied`);
            return;
        }
        console.error(`patch-glue: PATTERN NOT FOUND for ${name} — glue shape changed, update patch-glue.mjs`);
        failed = true;
        return;
    }
    src = src.split(from).join(to);
    console.log(`patch-glue: applied ${name}`);
}

// Emscripten 3.1.74+ dropped optional chaining here in favour of an explicit
// typeof check (`typeof document!="undefined"?document.querySelector…`).
// Accept either shape so a toolchain bump doesn't silently ship a broken
// shadow-DOM canvas lookup.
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
        console.log("patch-glue: shadow-dom canvas lookup already applied");
    } else {
        const hit = variants.find((v) => src.includes(v.from));
        if (!hit) {
            console.error(
                "patch-glue: PATTERN NOT FOUND for shadow-dom canvas lookup — glue shape changed, update patch-glue.mjs",
            );
            failed = true;
        } else {
            src = src.split(hit.from).join(hit.to);
            console.log("patch-glue: applied shadow-dom canvas lookup");
        }
    }
}

// Guest self-exit crash (Executor's Browser File ▸ Quit → ExitToShell →
// process exit). Executor runs main()/SDL on a proxied pthread; when it
// exits, that thread dies but SDL's DOM input listeners stay attached to
// the canvas. The next mouse/key event then calls
// emscripten_run_callback_on_thread to proxy the SDL callback onto the dead
// thread, emscripten_proxy_async fails, and the compiled-in assert aborts
// (`emscripten_proxy_async failed`, callback.c:42) → RuntimeError:
// unreachable → desktop BSOD. Emscripten keeps the runtime alive here (the
// registered event callbacks hold a keepalive), so onExit is never reached
// to clean the listeners up. Guard every proxied event handler on the
// target thread still being live (present in PThread.pthreads); once it has
// exited, the stray input is dropped instead of asserting. Two forms — the
// mouse handler is braced, the rest (key/wheel/focus/touch/…) are not — and
// the canvasResized proxy uses a different variable, so it's untouched.
// Braced/mouse form: older emscriptens inlined the proxy call; 3.1.74+
// allocates a mouseEventData buffer first; 7.0.0+ unified the mouse handler to
// fillMouseEventData + unbraced if(targetThread). Match any of them.
{
    const braced = [
        {
            from: "if(targetThread){__emscripten_run_callback_on_thread(",
            to: "if(targetThread&&PThread.pthreads[targetThread]){__emscripten_run_callback_on_thread(",
        },
        {
            from: "if(targetThread){var mouseEventData=_malloc(64);",
            to: "if(targetThread&&PThread.pthreads[targetThread]){var mouseEventData=_malloc(64);",
        },
        {
            from: "fillMouseEventData(JSEvents.mouseEvent,e,target);if(targetThread)__emscripten_run_callback_on_thread(",
            to: "fillMouseEventData(JSEvents.mouseEvent,e,target);if(targetThread&&PThread.pthreads[targetThread])__emscripten_run_callback_on_thread(",
        },
    ];
    const already = braced.some((v) => src.includes(v.to));
    if (already) {
        console.log("patch-glue: proxy-to-dead-thread guard (braced) already applied");
    } else {
        const hit = braced.find((v) => src.includes(v.from));
        if (!hit) {
            console.error(
                "patch-glue: PATTERN NOT FOUND for proxy-to-dead-thread guard (braced) — glue shape changed, update patch-glue.mjs",
            );
            failed = true;
        } else {
            src = src.split(hit.from).join(hit.to);
            console.log("patch-glue: applied proxy-to-dead-thread guard (braced)");
        }
    }
}
replace(
    "proxy-to-dead-thread guard (unbraced)",
    "if(targetThread)__emscripten_run_callback_on_thread(",
    "if(targetThread&&PThread.pthreads[targetThread])__emscripten_run_callback_on_thread(",
);

// Route the guest's own exit to the app so the pc window/tray tear down
// cleanly (like a Shut Down) instead of leaving a frozen dead Mac. The
// runtime is kept alive at exit so _proc_exit skips Module.onExit, but it
// still calls quit_ on the main thread — invoke onExit from there so the
// driver's onExit hook fires reliably (it's idempotent; the driver latches
// a one-shot flag). The ExitStatus throw is preserved so the normal unwind
// is unchanged.
replace(
    "guest-exit onExit hook",
    "var quit_=(status,toThrow)=>{throw toThrow}",
    "var quit_=(status,toThrow)=>{try{Module['onExit']?.(status)}catch(e){}throw toThrow}",
);

// jsconfig's checkJs would otherwise deep-check the emitted glue when an app
// imports it (same reason the bundler vendors use build.json tsNoCheck).
if (!src.startsWith("// @ts-nocheck")) {
    src = "// @ts-nocheck\n" + src;
    console.log("patch-glue: prepended @ts-nocheck");
}

if (failed) process.exit(1);
writeFileSync(file, src);
