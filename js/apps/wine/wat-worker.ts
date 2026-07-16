// wat-worker.js — compile the wine-assembly interpreter OFF the main thread.
//
// The vendored runtime ships no prebuilt .wasm: lib/compile-wat.js (a pure-JS
// WAT→wasm compiler) assembles ~48k lines of src/*.wat at boot. That's seconds
// of synchronous CPU — forbidden on the main thread (.claude/rules/workers.md)
// — so this CLASSIC worker (importScripts; compile-wat.js is a classic script,
// which rules out a module worker) fetches + compiles the sources and posts
// back the WebAssembly.Module (structured-clonable same-origin). The caller
// (wine-window.ts ensureWasmModule) caches the module for the whole session.
const scope = (self as any);

scope.onmessage = async (e: MessageEvent) => {
  const tailCalls = !!(e.data && e.data.tailCalls);
  try {
    scope.importScripts(
      new URL("../../../vendor/wine-assembly/lib/compile-wat.js", scope.location.href).href,
    );
    const loadSource = (f: string) =>
      fetch(new URL("../../../vendor/wine-assembly/src/" + f, scope.location.href)).then((r) => {
        if (!r.ok) throw new Error("fetch src/" + f + ": HTTP " + r.status);
        return r.text();
      });
    const bytes = await scope.compileWat(loadSource, { tailCalls, sourceVersion: "pc" });
    const module = await WebAssembly.compile(bytes);
    scope.postMessage({ module });
  } catch (err) {
    scope.postMessage({ error: String((err instanceof Error && err.message) || err) });
  }
};
