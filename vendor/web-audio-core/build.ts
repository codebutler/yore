// Bun-only vendor recipe. No install scripts or Node device adapters execute.
const result = await Bun.build({
  root: new URL("./", import.meta.url).pathname,
  entrypoints: [new URL("./entry.mjs", import.meta.url).pathname],
  define: { Buffer: "undefined", process: "undefined" },
  target: "browser",
  format: "esm",
  minify: false,
  plugins: [
    {
      name: "host-boundary",
      setup(build) {
        build.onResolve({ filter: /\/(?:utils|worklet-module)\.js$/ }, (args) => {
          if (args.importer.includes("/web-audio-api/src/"))
            return { path: new URL("./host.mjs", import.meta.url).pathname };
        });
        build.onResolve({ filter: /^(?:node:|bun:|@audio\/speaker|@audio\/decode)/ }, (args) => {
          throw new Error(`Forbidden audio-core dependency: ${args.path}`);
        });
      },
    },
  ],
});
if (!result.success) throw new AggregateError(result.logs, "Audio graph build failed");
const text = await result.outputs[0].text();
await Bun.write(new URL("./web-audio-core.mjs", import.meta.url), text);
const names = [
  ...new Set(
    [...text.matchAll(/^\/\/ (?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)\//gm)].map(
      (match) => match[1],
    ),
  ),
].sort();
if (!names.length) throw new Error("No graph dependencies found for license collection");
const dependencies: Record<string, string> = {};
const licenses: string[] = [];
for (const name of names) {
  const directory = new URL("./node_modules/" + name + "/", import.meta.url);
  const pkg = await Bun.file(new URL("package.json", directory)).json();
  dependencies[name] = pkg.version;
  const candidates = ["LICENSE", "LICENSE.txt", "LICENSE.md", "license", "license.md"];
  let found = false;
  for (const filename of candidates) {
    const file = Bun.file(new URL(filename, directory));
    if (await file.exists()) {
      licenses.push(name + " " + pkg.version + "\n" + (await file.text()));
      found = true;
      break;
    }
  }
  if (!found && ["@audio/resample-polyphase", "periodic-function", "audio-effect"].includes(name)) {
    licenses.push(
      name +
        " " +
        pkg.version +
        "\n" +
        (await Bun.file(
          new URL(
            "./" + (name === "@audio/resample-polyphase" ? "resample" : name) + ".LICENSE",
            import.meta.url,
          ),
        ).text()),
    );
    found = true;
  }
  if (!found) throw new Error("Missing license for " + name);
}
await Bun.write(new URL("./LICENSE", import.meta.url), licenses.join("\n\n---\n\n"));
await Bun.write(
  new URL("./manifest.json", import.meta.url),
  JSON.stringify(
    {
      engine: "web-audio-api@1.5.6",
      dependencies,
      sha256: new Bun.CryptoHasher("sha256").update(text).digest("hex"),
      excluded: [
        "AudioContext device adapter",
        "@audio/speaker",
        "@audio/decode",
        "Node file/worklet loader",
      ],
    },
    null,
    2,
  ) + "\n",
);
