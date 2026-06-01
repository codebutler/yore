// Programmatic Bun.build for solid-js. vendor/build.sh runs this (instead of
// its default `bun build` CLI) because a subdir ships a build.mjs.
//
// Why custom: solid-js's package `exports` resolves to an INERT SSR "server"
// build under bun's default conditions (node/import) — signals don't react,
// the universal renderer does nothing. We MUST force the `browser` condition
// so the bundle ships solid's reactive build (dist/solid.js + the browser
// universal renderer). Without this the hello-world pipeline mounts dead DOM.
// (Pinned by the Phase 0 spike; versions: solid-js@1.9.3.)
//
// build.sh's post-steps (@ts-nocheck, expects verifier, SOURCE.md/LICENSE)
// run on the output afterward.

const result = await Bun.build({
  entrypoints: [new URL("./entry.mjs", import.meta.url).pathname],
  target: "browser",
  format: "esm",
  conditions: ["browser"],
  minify: { whitespace: true, identifiers: false, syntax: false },
  define: { "process.env.NODE_ENV": '"production"' },
});

if (!result.success) {
  for (const l of result.logs) console.error(l);
  throw new Error("[solid] build failed");
}

const text = await result.outputs[0].text();

// Self-containment guard: no bare specifiers should remain (everything inlined).
const specs = [];
const reFrom = /(?:^|[};\s])(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/g;
const reBare = /(?:^|[};\s])import\s*["']([^"']+)["']/g;
let m;
while ((m = reFrom.exec(text))) specs.push(m[1]);
while ((m = reBare.exec(text))) specs.push(m[1]);
const bare = [...new Set(specs.filter((s) => !s.startsWith(".")))];
if (bare.length) {
  throw new Error("[solid] bare specifiers leaked into bundle: " + bare.join(", "));
}

await Bun.write(new URL("./solid.mjs", import.meta.url).pathname, text);
console.log("[solid] wrote solid.mjs (" + text.length + " bytes)");
