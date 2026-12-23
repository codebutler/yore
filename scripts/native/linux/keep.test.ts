// yore-keep.c itself, built here: what it runs ends with whoever started it.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const builds = process.platform === "linux" && Bun.which("cc") !== null;
const folder = mkdtempSync(join(tmpdir(), "yk-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
const keep = join(folder, "yore-keep");
if (builds) {
  const flags = ["-std=c17", "-D_GNU_SOURCE", "-Wall", "-Werror", "-o", keep];
  const built = Bun.spawnSync(["cc", ...flags, join(import.meta.dir, "yore-keep.c")]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
}

const runs = (pid: number) => {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${String(pid)}/status`, "utf8"));
  } catch {
    return false;
  }
};
async function until(what: () => boolean) {
  for (let i = 0; i < 100 && !what(); i++) await Bun.sleep(50);
  expect(what()).toBe(true);
}
/** The process id the kept program wrote. */
async function written(file: string): Promise<number> {
  await until(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"));
  return Number(readFileSync(file, "utf8"));
}

test.skipIf(!builds)("what is kept ends when its starter's end closes, or is killed", async () => {
  // One that does not listen when it is told to end.
  const file = join(folder, "deaf");
  const deaf = `trap '' TERM; echo $$ > ${file}; while :; do sleep 0.1; done`;
  const run = Bun.spawn([keep, "/bin/sh", "-c", deaf], { stdin: "pipe" });
  const pid = await written(file);
  expect(readFileSync(`/proc/${String(pid)}/oom_score_adj`, "utf8").trim()).toBe("900");
  void run.stdin.end();
  expect(await run.exited).toBe(137);
  expect(runs(pid)).toBe(false);
});

test.skipIf(!builds)("a starter that is killed takes it along", async () => {
  const file = join(folder, "child");
  // The starter holds the other end of the input, as an app does.
  const script = `import { spawn } from "node:child_process";
    spawn(${JSON.stringify(keep)}, ["/bin/sh", "-c", "echo $$ > ${file}; exec sleep 60"], { stdio: ["pipe", "ignore", "ignore"] });
    setInterval(() => {}, 1000);`;
  const starter = Bun.spawn([process.execPath, "-e", script]);
  const pid = await written(file);
  starter.kill("SIGKILL");
  await until(() => !runs(pid));
});

test.skipIf(!builds)("the keeper killed, what it kept dies too", async () => {
  const file = join(folder, "orphan");
  const run = Bun.spawn([keep, "/bin/sh", "-c", `echo $$ > ${file}; exec sleep 60`], {
    stdin: "pipe",
  });
  const pid = await written(file);
  run.kill("SIGKILL");
  await until(() => !runs(pid));
});

test.skipIf(!builds)("it ends as what it ran did", async () => {
  expect(await Bun.spawn([keep, "/bin/sh", "-c", "exit 7"], { stdin: "pipe" }).exited).toBe(7);
  expect(await Bun.spawn([keep, "/nothing"], { stdin: "pipe", stderr: "ignore" }).exited).toBe(127);
});
