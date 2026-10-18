import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const gpu =
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_RTC_LIBRARY &&
  process.env.YORE_NET_TEST_RELAY
    ? test
    : test.skip;

gpu(
  "two native Skia peers exchange a frame, launch Home, edit and undo Page text, then revoke control",
  async () => {
    const child = new URL("./remote-desktop-peer-child.ts", import.meta.url).pathname;
    const shared = await mkdtemp(join(tmpdir(), "yore-rd-native-pair-"));
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: new URL("../../", import.meta.url).pathname,
        env: { ...process.env, YORE_RD_PAIR_COORD_FILE: join(shared, "host-home.json") },
        stdout: "inherit",
        stderr: "inherit",
      });
    const host = launch("host");
    try {
      // The local relay replays signed host advertisements, so the client can
      // start immediately. Distinct child processes also give each desktop
      // independent identity, SDL state, and native RTC globals.
      const client = launch("client");
      try {
        expect(await client.exited).toBe(0);
      } finally {
        if (client.exitCode === null) client.kill();
      }
      expect(await host.exited).toBe(0);
    } finally {
      if (host.exitCode === null) host.kill();
      await rm(shared, { recursive: true, force: true });
    }
  },
  180_000,
);
