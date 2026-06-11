// Type sibling for dectalk.mjs. Hand-written: @dectalk/dectalk ships no
// type declarations — ttsapi.js is a raw Emscripten module factory.
// Keep in sync with entry.mjs.
export function ModuleFactory(
  moduleOverrides?: { locateFile?: (path: string, prefix: string) => string } & Record<string, unknown>,
): Promise<Record<string, any>>;
