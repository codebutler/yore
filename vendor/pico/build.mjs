// Preserve Pico's real Node/Bun loader; browsers never enter its Node branch.
// A browser-target filesystem shim is not a functioning native loader.
const result = await Bun.build({
  entrypoints: [new URL("./entry.mjs", import.meta.url).pathname],
  target: "browser",
  format: "esm",
  external: ["node:module"],
  minify: { whitespace: true },
});
if (!result.success) throw new AggregateError(result.logs, "Pico bundle failed");
await Bun.write(new URL("./pico.mjs", import.meta.url), result.outputs[0]);
