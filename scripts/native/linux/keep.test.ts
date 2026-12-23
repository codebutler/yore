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

test.skipIf(!builds)("one that is shut in reads what is named, and calls nobody", async () => {
  const model = join(folder, "model");
  const letter = join(folder, "letter");
  await Bun.write(model, "of a stranger");
  await Bun.write(letter, "mine");
  const said = async (script: string) => {
    const run = Bun.spawn(
      [keep, "--read", model, "--socket", folder, "/usr/bin/bash", "-c", script],
      {
        stdin: "pipe",
        stderr: "pipe",
      },
    );
    const [out, errors] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    return { out: out.trim(), errors };
  };
  const { out, errors } = await said(`cat ${model}; grep Seccomp: /proc/self/status || echo no`);
  expect(out).toContain("of a stranger");
  // What other programs were started with is in /proc, which is shut too.
  const files = !errors.includes("no Landlock");
  if (files) {
    expect((await said(`cat ${letter} || echo no`)).out).toBe("no");
    expect((await said(`cat /proc/$PPID/environ || echo no`)).out).toBe("no");
    expect((await said(`echo x > ${letter} || echo no`)).out).toBe("no");
  }
  // Somebody does listen there.
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const call = `(exec 3<>/dev/tcp/127.0.0.1/${String(server.port)}) && echo called || echo no`;
  expect((await said(call)).out).toBe("no");
  expect(await Bun.$`bash -c ${call}`.text()).toBe("called\n");
  void server.stop(true);
});

test.skipIf(!builds)("it ends as what it ran did", async () => {
  expect(await Bun.spawn([keep, "/bin/sh", "-c", "exit 7"], { stdin: "pipe" }).exited).toBe(7);
  expect(await Bun.spawn([keep, "/nothing"], { stdin: "pipe", stderr: "ignore" }).exited).toBe(127);
});
