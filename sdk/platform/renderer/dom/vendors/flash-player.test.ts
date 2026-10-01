import { expect, test } from "bun:test";

test("Flash capability iframe boots its renderer-owned TypeScript bridge", async () => {
  const html = await Bun.file(
    new URL("../../../vendors/flash/player.html", import.meta.url),
  ).text();
  expect(html).toContain('type="module" src="player.ts"');
  expect(
    await Bun.file(new URL("../../../vendors/flash/player.ts", import.meta.url)).exists(),
  ).toBe(true);
});

test("Flash bridge resolves the vendored Ruffle runtime from its platform location", async () => {
  const source = await Bun.file(
    new URL("../../../vendors/flash/player.ts", import.meta.url),
  ).text();
  expect(source).toContain("../../../../vendor/ruffle/ruffle.js");
});
