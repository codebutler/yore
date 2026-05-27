// Wren scripting runtime. Loads the Wren VM compiled to WebAssembly
// (vendor/wren/, built by vendor/wren/build.sh) and runs a script against a
// host-supplied `Slide` object. See vendor/wren/wren_host.c for the C side
// of the bridge — the foreign methods there call into `globalThis.__wrenHost`,
// which we install for the duration of each run.
//
// Why a serialised queue: the module is built with Emscripten ASYNCIFY so the
// `answer`/`wait` foreign methods can block the Wren fiber on a JS promise.
// ASYNCIFY keeps exactly one suspended call stack per module instance, so two
// overlapping runs would corrupt each other. We chain runs through `tail` to
// guarantee one at a time.

import createWrenModule from "../../vendor/wren/wren.mjs";

// Every script is compiled with this line prepended, so a button script can
// be a bare `Slide.next()` rather than boilerplate. Errors reported in the
// "main" module have their line numbers shifted back by this many lines.
const PRELUDE = 'import "slide" for Slide\n';
const PRELUDE_LINES = 1;

let modulePromise = null;
function loadModule() {
  if (!modulePromise) modulePromise = createWrenModule();
  return modulePromise;
}

let tail = Promise.resolve();

/**
 * Run Wren [source] with the foreign `Slide` class bound to [host].
 *
 * @param {string} source
 * @param {{
 *   goTo(index: number): void,
 *   count(): number,
 *   index(): number,
 *   beep(): void,
 *   wait(seconds: number): unknown,
 *   answer(message: string): unknown,
 *   openUrl(url: string): void,
 *   openFile(path: string): void,
 *   write?(text: string): void,
 *   error?(type: number, module: string, line: number, message: string): void,
 * }} host
 * @returns {Promise<number>} Wren result: 0 success, 1 compile error, 2 runtime error.
 */
export function runWren(source, host) {
  const job = () => execute(source, host);
  const p = tail.then(job, job);
  tail = p.then(
    () => {},
    () => {},
  ); // keep the chain alive past failures
  return p;
}

async function execute(source, host) {
  const Module = await loadModule();
  globalThis.__wrenHost = adapt(host);
  const ptr = allocUtf8(Module, PRELUDE + String(source ?? ""));
  try {
    return await Module.ccall("wren_run", "number", ["number"], [ptr], { async: true });
  } finally {
    Module._free(ptr);
    globalThis.__wrenHost = null;
  }
}

// Normalise the host into exactly the shape wren_host.c's EM_JS bridges call,
// coercing numbers to ints, wrapping the async methods in Promises, and
// supplying console-logging defaults for write/error.
function adapt(host) {
  return {
    goTo: (i) => host.goTo(i | 0),
    count: () => host.count() | 0,
    index: () => host.index() | 0,
    beep: () => host.beep(),
    openUrl: (url) => host.openUrl(url),
    openFile: (path) => host.openFile(path),
    answer: (message) => Promise.resolve(host.answer(message)),
    wait: (seconds) => Promise.resolve(host.wait(seconds)),
    write:
      host.write ||
      ((text) => {
        if (text !== "\n") console.log("[wren]", String(text).replace(/\n$/, ""));
      }),
    error: (type, module, line, message) => {
      const adjusted = module === "main" && line >= 0 ? line - PRELUDE_LINES : line;
      if (host.error) host.error(type, module, adjusted, message);
      else console.warn("[wren] error", module, adjusted, message);
    },
  };
}

function allocUtf8(Module, str) {
  const bytes = Module.lengthBytesUTF8(str) + 1;
  const ptr = Module._malloc(bytes);
  Module.stringToUTF8(str, ptr, bytes);
  return ptr;
}
