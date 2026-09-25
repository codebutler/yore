// wat-worker.js — compile the wine-assembly interpreter OFF the main thread.
//
// The vendored runtime ships no prebuilt .wasm: lib/compile-wat.js (a pure-JS
// WAT→wasm compiler) assembles ~48k lines of src/*.wat at boot. That's seconds
// of synchronous CPU — forbidden on the main thread (.claude/rules/workers.md)
// — so this CLASSIC worker (importScripts; compile-wat.js is a classic script,
// which rules out a module worker) fetches + compiles the sources and posts
// back the WebAssembly.Module (structured-clonable same-origin). The caller
// (wine-window.ts ensureWasmModule) caches the module for the whole session.
//
// Compiled under the root tsconfig's `dom` lib (alongside every other project
// .ts), where `self` resolves as `Window` — which has no `importScripts` and
// doesn't know about the vendored `compileWat` global a classic worker
// actually gets at runtime via importScripts. `WorkerScope` is the structural
// slice this file drives (same reasoning/shape as guest-main.ts's own
// `WorkerScope` cast).
interface WorkerScope {
  onmessage: ((e: MessageEvent) => unknown) | null;
  postMessage(msg: { module: WebAssembly.Module } | { error: string }): void;
  importScripts(...urls: string[]): void;
  location: { href: string };
  compileWat(
    loadSource: (f: string) => Promise<string>,
    opts: { tailCalls: boolean; sourceVersion: string },
  ): Promise<Uint8Array<ArrayBuffer>>;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = async (e: MessageEvent) => {
  const data = e.data as { tailCalls?: boolean } | undefined;
  const tailCalls = !!data?.tailCalls;
  try {
    scope.importScripts(
      new URL("../../../vendor/wine-assembly/lib/compile-wat.js", scope.location.href).href,
    );
    const loadSource = (f: string) =>
      fetch(new URL("../../../vendor/wine-assembly/src/" + f, scope.location.href)).then((r) => {
        if (!r.ok) throw new Error("fetch src/" + f + ": HTTP " + r.status);
        return r.text();
      });
    const bytes = await scope.compileWat(loadSource, { tailCalls, sourceVersion: "yore" });
    const module = await WebAssembly.compile(bytes);
    scope.postMessage({ module });
  } catch (err) {
    scope.postMessage({ error: String((err instanceof Error && err.message) || err) });
  }
};
