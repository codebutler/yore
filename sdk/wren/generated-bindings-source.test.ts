import { expect, test } from "bun:test";
import { generatedBindingsSource } from "./generated-bindings-source.ts";
import { fullGeneratedBindings } from "./full-generated-bindings.ts";

test("a selected source owns a realm, preserves real calls, and refuses unavailable capabilities", async () => {
  expect(generatedBindingsSource()).toBe(fullGeneratedBindings);
  const child = Bun.spawn(
    [
      process.execPath,
      new URL("../../scripts/native/scriptc/generated-bindings-check.ts", import.meta.url).pathname,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).toBe("");
  expect(status).toBe(0);
  expect(stdout).toContain(
    "main and worker calls, named refusals, explicit overrides, sandbox baseline refusal",
  );
  expect(generatedBindingsSource()).toBe(fullGeneratedBindings);
}, 10000);
