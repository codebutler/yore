// yore-apart.c itself, built here: what it becomes reaches its own abstract
// sockets and nobody else's.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const builds = process.platform === "linux" && Bun.which("cc") !== null;
const folder = mkdtempSync(join(tmpdir(), "ya-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
const build = (name: string, ...flags: string[]) => {
  const program = join(folder, name);
  const source = join(import.meta.dir, "yore-apart.c");
  const all = ["-std=c17", "-D_GNU_SOURCE", "-Wall", "-Wextra", "-Werror", ...flags];
  const built = Bun.spawnSync(["cc", ...all, "-o", program, source]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  return program;
};
/** Whether this kernel can (Linux 6.12, and Landlock is on). */
const [major = 0, minor = 0] = builds
  ? readFileSync("/proc/sys/kernel/osrelease", "utf8").split(".").map(Number)
  : [];
const LSM = "/sys/kernel/security/lsm";
const can =
  builds &&
  existsSync(LSM) &&
  (major > 6 || (major === 6 && minor >= 12)) &&
  readFileSync(LSM, "utf8").includes("landlock");

const name = `\0yore-apart-test-${String(process.pid)}`;
const script = `
  const reach = (unix) => Bun.connect({ unix, socket: { data() {} } }).then(() => true, () => false);
  const own = ${JSON.stringify(`${name}-own`)};
  Bun.listen({ unix: own, socket: { data() {} } });
  console.log(JSON.stringify([await reach(${JSON.stringify(name)}), await reach(own)]));
  process.exit(0);`;
const reached = (apart: string) => {
  const run = Bun.spawnSync([apart, process.execPath, "-e", script]);
  return JSON.parse(run.stdout.toString()) as unknown;
};

test.skipIf(!can)("it reaches no abstract socket of a program outside", () => {
  using server = Bun.listen({ unix: name, socket: { data() {} } });
  expect(server).toBeDefined();
  const apart = build("yore-apart");
  expect(reached(apart)).toEqual([false, true]);
  expect(Bun.spawnSync([apart, "--check"]).exitCode).toBe(0);
});

test.skipIf(!builds)("where the kernel cannot, it says so and starts nothing", () => {
  const apart = build("yore-apart-old", "-DSHUT_IN_TEST_ABI=5");
  expect(Bun.spawnSync([apart, "--check"]).exitCode).toBe(1);
  const run = Bun.spawnSync([apart, "sh", "-c", "echo started"]);
  expect(run.exitCode).toBe(126);
  expect(run.stdout.toString()).toBe("");
});

test.skipIf(!can)("it is the program it was given, with its end", () => {
  const apart = build("yore-apart-again");
  expect(Bun.spawnSync([apart, "sh", "-c", "exit 7"]).exitCode).toBe(7);
  expect(Bun.spawnSync([apart, "/not/there"]).exitCode).toBe(127);
});
