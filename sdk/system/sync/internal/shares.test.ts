import { expect, test } from "bun:test";

async function run(mode: string): Promise<void> {
  const fixture = new URL("./shares.fixture.mjs", import.meta.url).pathname;
  const child = Bun.spawn([process.execPath, fixture, mode], { stdout: "pipe", stderr: "pipe" });
  const [code, said] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code === 0 ? "" : said).toBe("");
}

test("each share joined by a link gets a folder of its own", () => run("own-folders"));
test("a folder in, around or of another share is refused", () => run("overlap"));
test("a moved share goes on in its new folder, and never in another's", () => run("move"));
