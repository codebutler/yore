// yore-internet.c itself, built here: what it starts reaches nothing of this computer
// and nothing beside it, and is not started where that cannot be done.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "yi-"));
const internet = join(folder, "yore-internet");
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
const builds = process.platform === "linux" && Bun.which("cc") !== null;
if (builds) {
  const source = join(import.meta.dir, "yore-internet.c");
  const flags = ["-std=c17", "-D_GNU_SOURCE", "-Wall", "-Wextra", "-Werror"];
  const built = Bun.spawnSync(["cc", ...flags, "-o", internet, source]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
}
/** Whether pasta is here and may make a network (in a container it may not). */
const can =
  builds &&
  Bun.which("pasta") !== null &&
  Bun.spawnSync(["pasta", "--quiet", "--config-net", "true"]).exitCode === 0;

test.skipIf(!can)("it reaches no port or abstract socket of this computer", () => {
  using port = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } });
  const name = `\0yore-internet-test-${String(process.pid)}`;
  using service = Bun.listen({ unix: name, socket: { data() {} } });
  expect(service).toBeDefined();
  const own = Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .flatMap(({ family, address }) => (family === "IPv4" ? [address] : []));
  const script = `
    const reach = (where) =>
      Promise.race([
        Bun.connect({ ...where, socket: { data() {} } }).then(() => true, () => false),
        Bun.sleep(1000).then(() => false),
      ]);
    const all = [{ unix: ${JSON.stringify(name)} }];
    for (const hostname of ${JSON.stringify(own)}) all.push({ hostname, port: ${String(port.port)} });
    console.log(JSON.stringify(await Promise.all(all.map(reach))));
    process.exit(0);`;
  const reached = (...command: string[]) =>
    JSON.parse(Bun.spawnSync(command).stdout.toString()) as boolean[];
  expect(own).toContain("127.0.0.1");
  expect(reached(process.execPath, "-e", script)).not.toContain(false);
  expect(reached(internet, process.execPath, "-e", script)).not.toContain(true);
});

// By the card a program is past the routes, and every address is a neighbour.
test.skipIf(!can)("the network card looks for no neighbour", () => {
  const settings = ["mcast_solicit", "ucast_solicit", "app_solicit"];
  const paths = settings.map((name) => `/proc/sys/net/ipv4/neigh/net0/${name}`);
  const run = Bun.spawnSync([internet, "cat", ...paths]);
  expect(run.stdout.toString()).toBe("0\n0\n0\n");
});

test.skipIf(!can)("it is the program it was given, with its end", () => {
  expect(Bun.spawnSync([internet, "sh", "-c", "exit 7"]).exitCode).toBe(7);
  expect(Bun.spawnSync([internet, "/not/there"]).exitCode).toBe(127);
  expect(Bun.spawnSync([internet, "--check"]).stdout.toString()).toBe("192.0.2.3\n");
});

test.skipIf(!builds)("where there is no pasta it says so and starts nothing", () => {
  for (const args of [["--check"], ["/bin/sh", "-c", "echo started"]]) {
    const run = Bun.spawnSync([internet, ...args], { env: { PATH: folder } });
    expect(run.exitCode).toBe(126);
    expect(run.stdout.toString()).toBe("");
    expect(run.stderr.toString()).toContain("pasta");
  }
});

test.skipIf(!builds)("it starts nothing in the network it came from", () => {
  const here = "stat -Lc %i /proc/self/ns/net";
  const network = Bun.spawnSync(["sh", "-c", here]).stdout.toString().trim();
  const run = Bun.spawnSync([internet, "--inside", network, "", "/bin/echo", "started"]);
  expect(run.exitCode).toBe(126);
  expect(run.stdout.toString()).toBe("");
});
