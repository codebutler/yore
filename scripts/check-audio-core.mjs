import { z } from "zod";
/** Build output must be self-contained JS DSP, not Node compatibility or native addons. */
/** @param {string} source */
export function audioCoreViolations(source) {
  const imports = new Bun.Transpiler({ loader: "js" }).scanImports(source);
  const errors = imports.map((item) => `External audio-core dependency: ${item.path}`);
  for (const pattern of [
    /\b(?:process|Buffer)\s*\./,
    /\brequire\s*\(\s*["'](?:node:|fs["']|path["']|os["']|module["']|child_process["'])/,
    /["'][^"']*\.node["']/,
  ])
    if (pattern.test(source)) errors.push(`Node API or native addon: ${pattern.toString()}`);
  return errors;
}
if (import.meta.main) {
  const source = await Bun.file(
    new URL("../vendor/web-audio-core/web-audio-core.mjs", import.meta.url),
  ).text();
  const manifest = z
    .object({ sha256: z.string() })
    .parse(
      await Bun.file(new URL("../vendor/web-audio-core/manifest.json", import.meta.url)).json(),
    );
  const errors = audioCoreViolations(source);
  if (new Bun.CryptoHasher("sha256").update(source).digest("hex") !== manifest.sha256)
    errors.push("Audio graph artifact differs from its build manifest");
  for (const file of [
    "assets.ts",
    "tasks.ts",
    "graph-worker.ts",
    "graph-worker-runtime.ts",
    "pacer.ts",
  ]) {
    const code = await Bun.file(
      new URL("../sdk/platform/native/audio/" + file, import.meta.url),
    ).text();
    const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(code);
    if (imports.some((item) => !item.path.startsWith(".") && item.path !== "bun:ffi"))
      errors.push("Non-Bun audio host dependency in " + file);
  }
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("✓ Audio graph: self-contained JS DSP; native graph host uses Bun/web APIs only.");
}
