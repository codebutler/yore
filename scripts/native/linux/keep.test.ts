// yore-keep.c itself, built here: what it runs ends with whoever started it.
import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const builds = process.platform === "linux" && Bun.which("cc") !== null;
const folder = mkdtempSync(join(tmpdir(), "yk-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
const keep = join(folder, "yore-keep");
/** The same on a kernel without Landlock. */
const without = join(folder, "yore-keep-without");
const check = join(folder, "keep-check");
if (builds)
  for (const [program, source, ...more] of [
    [keep, "yore-keep.c"],
    [without, "yore-keep.c", "-DSHUT_IN_TEST_ABI=0"],
    [check, "keep-check.c", "-pthread"],
  ] as const) {
    const flags = ["-std=c17", "-D_GNU_SOURCE", "-Wall", "-Wextra", "-Werror", ...more];
    const built = Bun.spawnSync(["cc", ...flags, "-o", program, join(import.meta.dir, source)]);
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

/** Shut in with a stranger's file: what it could do, and what it could not. */
async function shutIn(keeper: string) {
  const home = mkdtempSync(join(folder, "home-"));
  const at = (name: string) => join(home, name);
  for (const name of ["bin", "sockets"]) mkdirSync(at(name));
  copyFileSync(check, at("bin/check"));
  chmodSync(at("bin/check"), 0o755);
  writeFileSync(at("model"), "of a stranger");
  writeFileSync(at("letter"), "mine", { mode: 0o600 });
  // Somebody does listen: at a port, and for datagrams, as the session's
  // service manager and its log do.
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const box = Bun.spawn(["python3", "-c", BOX, at("box")], { stdout: "pipe" });
  await until(() => existsSync(at("box")));
  const run = Bun.spawn(
    [
      ...[keeper, "--read", at("model"), "--socket", at("sockets"), at("bin/check")],
      ...[at("model"), at("sockets"), at("letter"), String(process.pid)],
      ...[String(server.port), at("box")],
    ],
    { stdin: "pipe", stderr: "pipe" },
  );
  const said = await new Response(run.stdout).text();
  const errors = await new Response(run.stderr).text();
  const code = await run.exited;
  box.kill();
  void server.stop(true);
  expect(readFileSync(at("letter"), "utf8")).toBe("mine");
  expect(statSync(at("letter")).mode & 0o777).toBe(0o600);
  const words = said.trim().split("\n");
  return {
    code,
    errors,
    could: words.filter((line) => line.endsWith(" 1")).map((line) => line.slice(0, -2)),
    tried: words.length,
    // It says nothing more when another program took its place.
    last: words.at(-1),
  };
}
const BOX = `import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM); s.bind(sys.argv[1]); time.sleep(60)`;
const canShutIn = () => Bun.spawnSync([keep, "--can-shut-in"]).exitCode === 0;

test.skipIf(!builds)("a stranger's file can only be read and answered about", async () => {
  // A kernel without Landlock is the next test's.
  if (!canShutIn()) return;
  const { could, tried, last, code } = await shutIn(keep);
  expect(last).toBe("run 0");
  // Every other call keep-check.c makes would harm the user, and is refused.
  expect(could).toEqual([
    "read-model",
    "answer",
    "remove-own-socket",
    "start-thread",
    "take-memory",
  ]);
  expect(tried).toBeGreaterThan(40);
  expect(code).toBe(0);
});

test.skipIf(!builds)("where the kernel has no Landlock nothing is started", async () => {
  const { code, could, errors } = await shutIn(without);
  expect(code).toBe(126);
  expect(could).toEqual([]);
  expect(errors).toContain("no Landlock");
  expect(Bun.spawnSync([without, "--can-shut-in"]).exitCode).toBe(126);
});

test.skipIf(!builds)("it ends as what it ran did", async () => {
  expect(await Bun.spawn([keep, "/bin/sh", "-c", "exit 7"], { stdin: "pipe" }).exited).toBe(7);
  expect(await Bun.spawn([keep, "/nothing"], { stdin: "pipe", stderr: "ignore" }).exited).toBe(127);
});
