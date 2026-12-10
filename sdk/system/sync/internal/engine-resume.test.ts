import { test } from "bun:test";

async function runFixture(mode: string): Promise<void> {
  const fixture = new URL("./engine-resume.fixture.mjs", import.meta.url);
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

test("resuming a share reconciles offline additions, edits, and deletions before joining", async () => {
  await runFixture("resume");
});

test("a peer edit after seeing an offline edit downloads cleanly", async () => {
  await runFixture("peer-edit");
});

test("an acknowledged clock does not make an older manifest overwrite an offline edit", async () => {
  await runFixture("stale-clock");
});

test("a later peer manifest with an acknowledged edit downloads cleanly", async () => {
  await runFixture("peer-manifest-edit");
});

test("adopting identical peer bytes clears the offline baseline before the next edit", async () => {
  await runFixture("noop-adopt");
});

test("accepting a peer deletion clears the offline baseline", async () => {
  await runFixture("delete-adopt");
});

test("accepting a peer folder clears the offline baseline", async () => {
  await runFixture("folder-adopt");
});

test("committing a peer transfer clears the offline baseline", async () => {
  await runFixture("chunk-adopt");
});

test("concurrent starts open one room and watcher", async () => {
  await runFixture("single-flight");
});

test("a slow share does not block another share from starting", async () => {
  await runFixture("parallel-shares");
});

test("resumable download persists partial chunks via openWrite and resumes after peer reconnect", async () => {
  await runFixture("resumable-download");
});

test("tombstone GC removes tombstones once all known peers acknowledge past their seq", async () => {
  await runFixture("tombstone-gc-ack");
});

test("tombstone GC removes TTL-expired tombstones at startup while keeping fresh ones", async () => {
  await runFixture("tombstone-gc-ttl");
});

test("paused shares remain visible in published status snapshots", async () => {
  await runFixture("paused-share-visible");
});
