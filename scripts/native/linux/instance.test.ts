import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAppInstance, openArguments, parseLaunch, type RunningApp } from "./instance.ts";

const made: string[] = [];
const runtimeFolder = async () => {
  const path = await mkdtemp(join(tmpdir(), "yi-"));
  made.push(path);
  return path;
};
afterEach(async () => {
  for (const path of made.splice(0)) await rm(path, { recursive: true, force: true });
});

const recorder = () => {
  const calls: string[] = [];
  const app: RunningApp = {
    open(request) {
      calls.push(`${request.kind} ${request.value}`);
      return Promise.resolve();
    },
    stays: () => Promise.resolve(),
    quit: () => Promise.resolve(true),
    activate: () => void calls.push("activate"),
  };
  return { calls, app };
};

/** What the app answers: "." once it has heard, "ok" once it has it all. */
function launch(runtime: string, id: string, cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    const socket = connect(join(runtime, "yore/apps", `${id}.sock`));
    let answer = "";
    socket.on("data", (chunk) => (answer += chunk.toString()));
    socket.on("end", () => {
      done(answer);
    });
    socket.on("error", fail);
    socket.write(["", cwd, ...args].map((each) => `${each}\0`).join("") + "\0");
  });
}

test("arguments are files from the folder they were given in, and URLs", () => {
  expect(
    openArguments(["a b.txt", "/x/y", "file:///t/c%20d", "https://e.f/", "--flag"], "/w"),
  ).toEqual([
    { kind: "file", value: "/w/a b.txt" },
    { kind: "file", value: "/x/y" },
    { kind: "file", value: "/t/c d" },
    { kind: "url", value: "https://e.f/" },
  ]);
});

test("after -e comes a command, whatever it looks like", () => {
  expect(openArguments(["-e", "vim", "--", "a:b", ""], "/w")).toEqual([
    { kind: "command", value: "vim", args: ["--", "a:b", ""], cwd: "/w" },
  ]);
  expect(openArguments(["-e"], "/w")).toEqual([]);
});

test("a launch is read once it is whole", () => {
  const bytes = new TextEncoder().encode("\0/w\0a\0\0");
  expect(parseLaunch(bytes.subarray(0, 4))).toBeNull();
  expect(parseLaunch(bytes)).toEqual({ token: "", cwd: "/w", args: ["a"] });
  expect(parseLaunch(new TextEncoder().encode("t\0/w\0\0"))).toEqual({
    token: "t",
    cwd: "/w",
    args: [],
  });
});

test("the running app opens what later launches name, and what came before it ran", async () => {
  const runtime = await runtimeFolder();
  const instance = await openAppInstance(runtime, "text", ["/first"]);
  try {
    const early = launch(runtime, "text", "/w", ["second.txt"]);
    // Heard before there is an app to open it.
    await Bun.sleep(50);
    const { calls, app } = recorder();
    instance.attach(app);
    expect(await early).toBe(".ok");
    expect(calls).toEqual(["file /first", "file /w/second.txt"]);
    await launch(runtime, "text", "/w", []);
    expect(calls.at(-1)).toBe("activate");
    // One a script asks something is only to run.
    expect(await launch(runtime, "text", "/w", ["--only-run"])).toBe(".ok");
    expect(calls).toHaveLength(3);
  } finally {
    instance.close();
  }
});

test("a killed app's socket does not stop the next one", async () => {
  const runtime = await runtimeFolder();
  (await openAppInstance(runtime, "calc", [])).close();
  await writeFile(join(runtime, "yore/apps/calc.sock"), "");
  const instance = await openAppInstance(runtime, "calc", []);
  instance.attach(recorder().app);
  try {
    expect(await launch(runtime, "calc", "/", [])).toBe(".ok");
  } finally {
    instance.close();
  }
});

test("a second instance started at once leaves the first its socket", async () => {
  const runtime = await runtimeFolder();
  const first = await openAppInstance(runtime, "calc", []);
  const { calls, app } = recorder();
  first.attach(app);
  const second = await openAppInstance(runtime, "calc", []);
  second.close();
  await launch(runtime, "calc", "/", []);
  expect(calls).toEqual(["activate"]);
  first.close();
});

test("of several first launches at once, one has the socket and keeps it", async () => {
  const runtime = await runtimeFolder();
  // What a killed app and a killed launch left.
  await mkdir(join(runtime, "yore/apps"), { recursive: true });
  await writeFile(join(runtime, "yore/apps/calc.sock"), "");
  await writeFile(join(runtime, "yore/apps/calc.sock.lock"), "2147483646");
  const heard: number[] = [];
  const instances = await Promise.all(
    [0, 1, 2, 3].map(async (n) => {
      const instance = await openAppInstance(runtime, "calc", []);
      instance.attach({ ...recorder().app, activate: () => void heard.push(n) });
      return instance;
    }),
  );
  await launch(runtime, "calc", "/", []);
  const [winner] = heard;
  // The others end without taking it along.
  instances.forEach((instance, n) => {
    if (n !== winner) instance.close();
  });
  await launch(runtime, "calc", "/", []);
  expect(heard).toEqual([winner, winner] as number[]);
  expect(await readdir(join(runtime, "yore/apps"))).toEqual(["calc.sock"]);
  instances[winner ?? 0]?.close();
});

test("an app that is ending says so by going, and the next start has its place", async () => {
  const runtime = await runtimeFolder();
  const fixture = join(import.meta.dir, "ending-app.fixture.ts");
  const running = Bun.spawn([process.execPath, fixture, runtime, "text", "300"], {
    stdout: "pipe",
  });
  const said = running.stdout.pipeThrough(new TextDecoderStream()).getReader();
  expect((await said.read()).value).toBe("ready\n");
  expect(await launch(runtime, "text", "/w", ["a"])).toBe(".ok");
  expect((await said.read()).value).toBe("file /w/a\n");
  running.kill("SIGTERM");
  expect((await said.read()).value).toBe("ending\n");
  // During the end: heard, never taken, and nothing of it was opened.
  expect(await launch(runtime, "text", "/w", ["b"])).toBe(".");
  expect(await running.exited).toBe(0);
  expect((await said.read()).done).toBe(true);
  // Just after it: nobody is there.
  const refused = await launch(runtime, "text", "/w", ["b"]).catch(() => "refused");
  expect(refused).toBe("refused");
  const next = await openAppInstance(runtime, "text", ["/w/b"]);
  const { calls, app } = recorder();
  next.attach(app);
  expect(await launch(runtime, "text", "/w", ["c"])).toBe(".ok");
  expect(calls).toEqual(["file /w/b", "file /w/c"]);
  next.close();
}, 15_000);
