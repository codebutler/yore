// The generated Emscripten glue uses these aborts for unresolved wasm imports.
const missingFunctionPattern = /missing function: ([A-Za-z0-9_$.]+)/g;

/** @param {string} glue */ export function parseMissingFunctionStubs(glue) {
  return [
    ...new Set(
      [...glue.matchAll(missingFunctionPattern)].map((match) => {
        const name = match[1];
        if (name === undefined) throw new Error("Missing wasm stub name");
        return name;
      }),
    ),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** @param {string} glue
 * @param {readonly string[]} baseline */
export function findNewMissingFunctionStubs(glue, baseline) {
  const known = new Set(baseline);
  return parseMissingFunctionStubs(glue).filter((name) => !known.has(name));
}
