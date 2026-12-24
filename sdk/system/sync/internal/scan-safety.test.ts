import { test } from "bun:test";

async function runFixture(mode: string): Promise<void> {
  const fixture = new URL("./scan-safety.fixture.mjs", import.meta.url);
  const child = Bun.spawn([process.execPath, fixture.pathname, mode], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`${mode} fixture failed:\n${stdout}${stderr}`);
}

test("a renamed or missing share root cannot delete peers' files", async () => {
  await runFixture("missing-root");
});

test("an unlistable subfolder cannot become a deletion", async () => {
  await runFixture("unlistable-subfolder");
});

test("an unreadable file cannot become a deletion", async () => {
  await runFixture("unreadable-file");
});

test("unchanged files reuse hashes and oversized files are not announced", async () => {
  await runFixture("scan-cost");
});

test("what a symbolic link leads to is not shared, and what was there is no deletion", async () => {
  await runFixture("links");
});
