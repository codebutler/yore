import { expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { foregroundGroup, linuxPtyHost, childEnvironment } from "./pty.ts";

/** Runs the user's shell and waits for what it says. */
function shell(cwd?: string) {
  let said = "";
  let code: number | null | undefined;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const pty = linuxPtyHost.openShell({
    cols: 91,
    rows: 33,
    ...(cwd ? { cwd } : {}),
    env: { TERM: "dumb" },
    onData: (bytes) => {
      said += decoder.decode(bytes, { stream: true });
    },
    onExit: (value) => {
      code = value;
    },
  });
  const until = async (done: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!done()) {
      if (Date.now() > end) throw new Error(`The shell said only: ${said}`);
      await Bun.sleep(10);
    }
  };
  return {
    pty,
    type: (text: string) => {
      pty.write(encoder.encode(text));
    },
    says: (text: string) => until(() => said.includes(text)),
    ended: async () => {
      await until(() => code !== undefined);
      return code;
    },
    said: () => said,
  };
}

test("a command runs in the shell's place, and ends the terminal with it", async () => {
  let said = "";
  const code = await new Promise((done) => {
    const pty = linuxPtyHost.openShell({
      cols: 80,
      rows: 24,
      command: ["/bin/sh", "-c", "test -t 0 && echo tty; exit 3"],
      onData: (bytes) => {
        said += new TextDecoder().decode(bytes);
      },
      onExit: done,
    });
    expect(pty.busy()).toBe(true);
  });
  expect(code).toBe(3);
  expect(said).toContain("tty");
});

test("the shell has a terminal of its own, of the size given, that resizes", async () => {
  const sh = shell(realpathSync(tmpdir()));
  sh.type("test -t 0 && echo is-a-$((1+0))-tty; stty size; pwd\n");
  await sh.says("is-a-1-tty");
  await sh.says("33 91");
  await sh.says(realpathSync(tmpdir()));
  sh.pty.resize({ cols: 120, rows: 40 });
  sh.type("stty size\n");
  await sh.says("40 120");
  sh.type("exit 3\n");
  expect(await sh.ended()).toBe(3);
  // What is typed or resized after it ended goes nowhere.
  sh.type("x");
  sh.pty.resize({ cols: 1, rows: 1 });
  sh.pty.close();
});

test("Ctrl+C interrupts what runs, not the shell; closing hangs up", async () => {
  const sh = shell();
  sh.type("echo rea$((0))dy; sleep 30\n");
  await sh.says("rea0dy");
  await Bun.sleep(200);
  if (existsSync("/proc/self/stat")) expect(sh.pty.busy()).toBe(true);
  sh.type("\u0003");
  sh.type("echo sta$((1))tus\n");
  await sh.says("sta1tus");
  sh.pty.close();
  expect(await sh.ended()).not.toBe(undefined);
});

test("a large paste arrives whole", async () => {
  const sh = shell();
  sh.type("stty -echo; cat | wc -c; echo co$((0))unted\n");
  await Bun.sleep(300);
  const line = `${"x".repeat(79)}\n`;
  for (let each = 0; each < 2000; each++) sh.type(line);
  sh.type("\u0004");
  await sh.says("co0unted");
  expect(sh.said()).toContain("160000");
  sh.pty.close();
});

test("a shell gets the user's environment, not this program's", () => {
  expect(
    childEnvironment(
      { HOME: "/home/a", YORE_FRAME_DEBUG: "1", SDL_APP_ID: "x", XDG_ACTIVATION_TOKEN: "t" },
      { TERM: "xterm-256color" },
    ),
  ).toEqual({ HOME: "/home/a", TERM: "xterm-256color" });
});

test("a computer under test keeps to its own relay in what a program starts", () => {
  const relay = { YORE_NET_TEST_RELAY: "ws://127.0.0.1:9000/" };
  expect(
    childEnvironment({ ...relay, YORE_NET_TEST_RELAY_OLD: "x", YORE_WORKER_THREAD: "1" }),
  ).toEqual(relay);
});

test("the group in front is read past any name", () => {
  expect(foregroundGroup("12 (a) b (c) S 1 12 12 34816 77 4194304")).toBe(77);
  expect(foregroundGroup("12 (sh) S 1 12 12 0 -1 4194304")).toBeNull();
});
