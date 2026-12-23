import { expect, test } from "bun:test";
import type { PtyHost, PtyOptions } from "../../../sdk/platform/pty.ts";
import { scopeGroup, shellFactory } from "./shells.ts";

function terminal() {
  const opened: PtyOptions[] = [];
  let closed = 0;
  const host: PtyHost = {
    openShell(options) {
      opened.push(options);
      return {
        write() {},
        resize() {},
        cwd: () => null,
        busy: () => false,
        close: () => void closed++,
      };
    },
  };
  return { host, opened, closed: () => closed };
}
const winsize = { cols: 80, rows: 24 };

test("a shell that writes faster than the network takes is held, and goes on", async () => {
  const { host, opened, closed } = terminal();
  const held: boolean[] = [];
  const shell = await shellFactory(host, (_unit, on) => {
    held.push(on);
    return true;
  })({ winsize });
  opened[0]?.onData(new Uint8Array(10));
  const sent: (() => void)[] = [];
  const got: number[] = [];
  shell.onData((bytes) => {
    got.push(bytes.length);
    return new Promise<void>((done) => sent.push(done));
  });
  opened[0]?.onData(new Uint8Array(4_000_000));
  // What came before anyone listened comes first.
  expect(got).toEqual([10, 4_000_000]);
  expect(held).toEqual([true]);
  for (const done of sent) done();
  await Bun.sleep(0);
  expect(held).toEqual([true, false]);
  shell.kill();
  expect(closed()).toBe(1);
});

test("the end of a shell is told, also when nobody listened yet", async () => {
  const { host, opened } = terminal();
  const shell = await shellFactory(host, () => true)({ winsize });
  opened[0]?.onExit(0);
  let ended = 0;
  shell.onExit?.(() => ended++);
  expect(ended).toBe(1);
});

test("what a visitor started ends with the shell, whatever it ignores", async () => {
  const { host, opened } = terminal();
  const over: string[] = [];
  const end = (unit: string) => over.push(unit) > 0;
  const shell = await shellFactory(host, () => true, end, 1)({ winsize });
  shell.kill();
  opened[0]?.onExit(0);
  await Bun.sleep(20);
  expect(over).toHaveLength(1);
  expect(opened[0]?.command).toContain(`--unit=${over[0] ?? ""}`);
});

test("a scope's control group is found beside this process's", () => {
  const manager = "/user.slice/user-1000.slice/user@1000.service";
  expect(scopeGroup(`0::${manager}/app.slice/yore-netd.service\n`, "x.scope")).toBe(
    `/sys/fs/cgroup${manager}/app.slice/x.scope`,
  );
  expect(scopeGroup("0::/system.slice/x.service\n", "x.scope")).toBeNull();
});
