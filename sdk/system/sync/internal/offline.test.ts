import { expect, test } from "bun:test";

async function run(mode: string): Promise<void> {
  const fixture = new URL("./offline.fixture.mjs", import.meta.url).pathname;
  const child = Bun.spawn([process.execPath, fixture, mode], { stdout: "ignore", stderr: "pipe" });
  const [code, said] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code === 0 ? "" : said || `ended with ${String(code)}`).toBe("");
}

test("a share made or joined offline is there, and syncs once YoreNet is", () => run("offline"));
test("a share made offline syncs after the desktop started again", () => run("restart"));
test("a share syncs when YoreNet went and came back as it started", () => run("back-soon"));
test("a share that cannot be recorded leaves no folder behind", () => run("disk-full"));
