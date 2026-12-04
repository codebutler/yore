// The run-time half of the Wrench runtime: a packaged Wrench app's run path
// (installedAppModule → startRun) carries the Wren VM, the bindings and the
// form runtime, never Wrench's IDE — its designer, language service,
// debugger, edit-and-continue or design preview — nor YoreOS's composition.
import { expect, test } from "bun:test";
import { join } from "node:path";

/** What a packaged Wren app's run time must never carry. */
const IDE_ONLY =
  /^(apps\/wrench\/|sdk\/wren\/language\/|shell\/file-manager\/|shell\/platforms\/yoreos\.ts$|shell\/app-providers\.ts$|shell\/wrap-app-provider\.ts$|sdk\/wren\/debug-engine\.ts$|sdk\/wren\/runtime\/edit-continue\.ts$|sdk\/wren\/runtime\/design-preview\.ts$)/;

interface Input {
  readonly bytes: number;
  readonly imports: readonly { readonly path: string; readonly kind: string }[];
}

/** The import chain from `entry` to `target`, shortest first. */
function chainTo(inputs: Record<string, Input>, entry: string, target: string): string {
  const previous = new Map<string, { from: string; kind: string }>();
  const queue = [entry];
  const seen = new Set(queue);
  while (queue.length) {
    const file = queue.shift() ?? "";
    for (const edge of inputs[file]?.imports ?? []) {
      if (!inputs[edge.path] || seen.has(edge.path)) continue;
      seen.add(edge.path);
      previous.set(edge.path, { from: file, kind: edge.kind });
      queue.push(edge.path);
    }
  }
  const chain = [target];
  for (let step = previous.get(target); step; step = previous.get(step.from))
    chain.unshift(`${step.from} ${step.kind === "dynamic-import" ? "~import()~>" : "->"}`);
  return chain.join("\n    ");
}

test("a packaged Wren app's run time reaches no Wrench IDE code", async () => {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "fixtures/wren-run-entry.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  if (!result.success) throw new Error(result.logs.map(String).join("\n"));
  const inputs = (result.metafile?.inputs ?? {}) as Record<string, Input>;
  const files = Object.keys(inputs);
  const bytes = files.reduce((sum, file) => sum + (inputs[file]?.bytes ?? 0), 0);
  console.log(
    `[wren-graph] run time: ${String(files.length)} files, ${(bytes / 1e6).toFixed(2)} MB`,
  );
  const entry = files.find((file) => file.endsWith("fixtures/wren-run-entry.ts")) ?? "";
  // The bundle really holds the run time (an empty graph would pass vacuously).
  expect(files).toContain("sdk/wren/runtime/runtime.ts");
  // Each offender whose importer is not itself an offender: where the IDE
  // leaks in, with the chain that reaches it.
  const leaks = files
    .filter((file) => IDE_ONLY.test(file))
    .map((file) => ({ file, chain: chainTo(inputs, entry, file) }))
    .filter(({ chain }) => {
      const importer = chain.split("\n").at(-2)?.trim().split(" ")[0] ?? "";
      return !IDE_ONLY.test(importer);
    })
    .map(({ file, chain }) => `${file}\n    ${chain}`);
  expect(leaks).toEqual([]);
}, 60_000);
