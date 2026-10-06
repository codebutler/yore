import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("real Text share module awaits pending join and departure, destroys Yjs and preserves join failure", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("../../scripts/test-text-share-lifecycle.ts", import.meta.url)),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, output, errors }).toEqual({ code: 0, output: "", errors: "" });
});
