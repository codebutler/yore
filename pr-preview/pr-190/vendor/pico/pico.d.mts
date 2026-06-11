// Type sibling for pico.mjs. Hand-written: @echogarden/svoxpico-wasm ships
// no type declarations — its default export is a raw Emscripten module
// factory. Keep in sync with entry.mjs.
export function ModuleFactory(
  moduleOverrides?: { locateFile?: (path: string, prefix: string) => string } & Record<string, unknown>,
): Promise<Record<string, any>>;
