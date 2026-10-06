import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

test("shared desktop startup can invoke browser presentation hooks without a DOM", () => {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `
      import { prepareGridHighlightTitles, notifyDesktopHostLayoutChanged } from
        "./sdk/platform/renderer/dom/desktop-bootstrap.ts";
      prepareGridHighlightTitles();
      notifyDesktopHostLayoutChanged();
      console.log(JSON.stringify({ document: typeof document, window: typeof window }));
      `,
    ],
    { cwd: new URL("../../../../", import.meta.url), encoding: "utf8", timeout: 10000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({ document: "undefined", window: "undefined" });
});
