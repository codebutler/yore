import { test } from "bun:test";

test("resuming a share reconciles offline additions, edits, and deletions before joining", async () => {
  const fixture = new URL("./engine-resume.fixture.mjs", import.meta.url);
  const child = Bun.spawn([process.execPath, fixture.pathname], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`resume fixture failed:\n${stdout}${stderr}`);
});
