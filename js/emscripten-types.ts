// Type-only declarations for the emscripten/SDL glue's Module shape, shared
// by pc's classic-script engine drivers (DOOM/ScummVM/TIC-80/DOSBox/
// ClassiCube — js/apps/<name>/engine.ts). No runtime code: every export here
// is an `interface`/`type`, so importing this module is free under any
// tsconfig (root and nodom) and can never desync the boot graph.
//
// These types describe the untyped classic-script globals the vendored
// emscripten glue produces — see .claude/rules/sdl-emscripten.md for the
// underlying "classic-script global" contract (ABORT/calledRun resets, the
// window.Module === m ownership guard, JSEvents teardown, etc.) these types
// are shaped around. Each engine.ts extends the base interfaces below with
// its own engine-specific fields (DOOM's PThread/SDL2 audio, ClassiCube's
// ccTexturePackUrl, …) rather than redeclaring the common surface.

/** The emscripten in-memory FS handle hung off a booted Module (MEMFS/
 * IDBFS/NODEFS all expose this shape). Only the subset pc's engine drivers
 * actually call — extend here if a new engine needs more of it. */
export interface EmscriptenFS {
  createDataFile(
    parent: string,
    name: string,
    data: Uint8Array | string,
    canRead: boolean,
    canWrite: boolean,
  ): void;
  mkdir(path: string): void;
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string, opts?: { encoding?: string }): Uint8Array;
  stat(path: string): { mode: number };
  isDir(mode: number): boolean;
  readdir(path: string): string[];
  unlink(path: string): void;
  rmdir(path: string): void;
  trackingDelegate?: Record<string, unknown>;
}

/** emscripten's internal window/document/canvas listener table. The
 * platform EngineHost consumes this during teardown while the glue still
 * owns the engine globals. */
export interface EmscriptenJSEvents {
  removeAllEventListeners?(): void;
}
