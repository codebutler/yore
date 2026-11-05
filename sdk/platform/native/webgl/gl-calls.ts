// The WebGL context methods an Emscripten glue can call: the list a native
// WebGL context must implement before a wasm program built against that glue
// runs on it. Pure and headless (no FFI), so a coverage test can read a
// vendored glue and hold the native context to it.
//
// Emscripten's GL library reaches the context in four shapes, all counted:
//   GLctx.drawArrays(…)            — the usual dot call;
//   GLctx["drawArrays"](…)         — a bracketed name (minifiers emit it);
//   ctx.getExtension(…)            — helpers that take the context as their
//                                    `ctx` parameter (webgl_enable_*,
//                                    getEmscriptenSupportedExtensions);
//   GL.genObject(n, ids, "createBuffer", …) — glGen* name the factory as a
//                                    string the helper calls as
//                                    GLctx[createFunction]().
// A call on an object an extension returned (GLctx.disjointTimerQueryExt.
// queryCounterEXT(…)) is the extension's, not the context's, and is skipped.

const DOT_CALL = /(?<![.\w$])(?:GLctx|ctx)\.([A-Za-z_$][\w$]*)\s*\(/g;
const BRACKET_CALL = /(?<![.\w$])GLctx\[\s*(["'])([A-Za-z_$][\w$]*)\1\s*\]\s*\(/g;
const GEN_OBJECT = /\bgenObject\(\s*[^,()]+,\s*[^,()]+,\s*(["'])([A-Za-z_$][\w$]*)\1/g;

/** The sorted, unique context method names `glueSource` calls. */
export function glContextCalls(glueSource: string): string[] {
  const names = new Set<string>();
  for (const match of glueSource.matchAll(DOT_CALL)) if (match[1]) names.add(match[1]);
  for (const match of glueSource.matchAll(BRACKET_CALL)) if (match[2]) names.add(match[2]);
  for (const match of glueSource.matchAll(GEN_OBJECT)) if (match[2]) names.add(match[2]);
  return [...names].sort();
}
