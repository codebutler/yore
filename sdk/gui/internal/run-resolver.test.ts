import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inspectImportGraph } from "../../../scripts/renderer/import-graph.mjs";

const resolverUrl = new URL("./run-resolver.ts", import.meta.url).href;
const accessUrl = new URL("./run-access.ts", import.meta.url).href;
const styledUrl = new URL("../styled-text.ts", import.meta.url).href;
const stateUrl = new URL("./styled-text-state.ts", import.meta.url).href;

// Every entry runs in a fresh process so an earlier test cannot hide a TDZ
// failure by having initialized Run or its hooks in the module cache already.
for (const [name, url] of [
  ["resolver", resolverUrl],
  ["access", accessUrl],
  ["Run", styledUrl],
  ["renderer state", stateUrl],
] as const) {
  test(`Run hooks initialize when importing ${name} first`, () => {
    const script = `
      import assert from "node:assert/strict";
      const first = await import(${JSON.stringify(url)});
      if (${JSON.stringify(name)} === "resolver") {
        assert.throws(() => first.resolveRun(undefined), { message: "Run has not loaded" });
        assert.throws(() => first.formatRunValue(undefined, {}), { message: "Run has not loaded" });
      }
      const { Run } = await import(${JSON.stringify(styledUrl)});
      const access = await import(${JSON.stringify(accessUrl)});
      const hooks = await import(${JSON.stringify(resolverUrl)});
      const state = await import(${JSON.stringify(stateUrl)});
      assert.equal(access.resolveRun, hooks.resolveRun);
      assert.equal(access.formatRunValue, hooks.formatRunValue);
      const value = new Run("a", new Run("b").bold());
      const before = access.resolveRun(value);
      assert.deepEqual(before, {
        text: "ab", segments: [{ start: 1, end: 2, format: { weight: "bold" } }],
      });
      assert.equal(access.toRun(value), value);
      assert.equal(access.toRun(["a", new Run("b")]).text, "ab");
      const formatted = access.formatRunValue(value, { fontStyle: "oblique" });
      assert.notEqual(formatted, value);
      assert.deepEqual(access.resolveRun(value), before);
      assert.deepEqual(access.resolveRun(formatted), {
        text: "ab", segments: [
          { start: 0, end: 1, format: { fontStyle: "oblique" } },
          { start: 1, end: 2, format: { fontStyle: "oblique", weight: "bold" } },
        ],
      });
      const lowered = state.lowerStyledText(formatted);
      assert.deepEqual(state.lowerStyledText(state.raiseStyledText(lowered.styled)), lowered);
      console.log("Run hooks ready");
    `;
    const result = spawnSync(process.execPath, ["--eval", script], {
      encoding: "utf8",
      timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("Run hooks ready");
  });
}

test("the resolver leaf has no runtime dependency closure", () => {
  const entry = "sdk/gui/internal/run-resolver.ts";
  const graph = inspectImportGraph({
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    entries: [entry],
    traverseTypeOnly: false,
  });
  expect(graph.failures).toEqual([]);
  expect(graph.files).toEqual([entry]);
  expect(graph.edges.filter((edge) => !edge.typeOnly)).toEqual([]);
});
