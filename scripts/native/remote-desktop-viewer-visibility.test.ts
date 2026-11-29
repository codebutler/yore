import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const nativeVisibility =
  process.platform === "darwin" &&
  process.env.YORE_RD_NATIVE_VISIBILITY_TESTS === "1" &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_RTC_LIBRARY &&
  process.env.YORE_NET_TEST_RELAY
    ? test
    : test.skip;

nativeVisibility(
  "minimizing a native Skia viewer revokes control but retains viewing until fresh consent",
  async () => {
    const child = new URL("./remote-desktop-viewer-visibility-child.ts", import.meta.url).pathname;
    const shared = await mkdtemp(join(tmpdir(), "yore-rd-native-viewer-visibility-"));
    const coordinateFile = join(shared, "session");
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: new URL("../../", import.meta.url).pathname,
        env: { ...process.env, YORE_RD_VIEWER_VISIBILITY_COORD_FILE: coordinateFile },
        stdout: "inherit",
        stderr: "inherit",
      });
    const host = launch("host");
    const client = launch("client");
    const waitMarker = async (suffix: string) => {
      const deadline = performance.now() + 40_000;
      while (performance.now() < deadline) {
        if ((await readFile(`${coordinateFile}.${suffix}`, "utf8").catch(() => "")) === "1") return;
        if (host.exitCode !== null || client.exitCode !== null)
          throw new Error(`Native visibility peer exited before ${suffix}`);
        await Bun.sleep(50);
      }
      throw new Error(`Native viewer visibility step timed out: ${suffix}`);
    };
    const setMinimized = async (minimized: boolean) => {
      const script = `tell application "System Events" to tell (first process whose unix id is ${String(client.pid)}) to set value of attribute "AXMinimized" of first window to ${String(minimized)}`;
      const action = Bun.spawn(["osascript", "-e", script], { stdout: "pipe", stderr: "pipe" });
      const [status, stderr] = await Promise.all([
        action.exited,
        new Response(action.stderr).text(),
      ]);
      if (status !== 0) throw new Error(`macOS viewer minimization failed: ${stderr}`);
    };
    let minimized = false;
    try {
      await Promise.all([waitMarker("host-control"), waitMarker("client-control")]);
      await setMinimized(true);
      minimized = true;
      await Promise.all([waitMarker("host-revoked"), waitMarker("client-view-only")]);
      await setMinimized(false);
      minimized = false;
      await Bun.write(`${coordinateFile}.resume`, "1");
      await Promise.all([waitMarker("host-regained"), waitMarker("client-regained")]);
      await Bun.write(`${coordinateFile}.done`, "1");
      expect(await client.exited).toBe(0);
      expect(await host.exited).toBe(0);
    } finally {
      if (minimized && client.exitCode === null) await setMinimized(false).catch(() => {});
      if (client.exitCode === null) client.kill();
      if (host.exitCode === null) host.kill();
      await rm(shared, { recursive: true, force: true });
    }
  },
  180_000,
);
