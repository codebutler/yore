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
    if (src.includes(to)) {
        console.log(`patch-glue: ${name} already applied`);
        return;
    }
    if (!src.includes(from)) {
        console.error(`patch-glue: PATTERN NOT FOUND for ${name} — glue shape changed, update patch-glue.mjs`);
        failed = true;
        return;
    }
    src = src.split(from).join(to);
    console.log(`patch-glue: applied ${name}`);
}

replace(
    "shadow-dom canvas lookup",
    "var findEventTarget=target=>{target=maybeCStringToJsString(target);var domElement=specialHTMLTargets[target]||globalThis.document?.querySelector(target);return domElement};",
    "var findEventTarget=target=>{target=maybeCStringToJsString(target);if((target==='#canvas'||target==='canvas')&&Module['canvas'])return Module['canvas'];var domElement=specialHTMLTargets[target]||globalThis.document?.querySelector(target);return domElement};",
);

// jsconfig's checkJs would otherwise deep-check the emitted glue when an app
// imports it (same reason the bundler vendors use build.json tsNoCheck).
if (!src.startsWith("// @ts-nocheck")) {
    src = "// @ts-nocheck\n" + src;
    console.log("patch-glue: prepended @ts-nocheck");
}

if (failed) process.exit(1);
writeFileSync(file, src);
