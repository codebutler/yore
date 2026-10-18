import { expect, test } from "bun:test";

const gpu =
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_RTC_LIBRARY &&
  process.env.YORE_NET_TEST_RELAY
    ? test
    : test.skip;

gpu(
  "two independent native Skia desktops exchange an approved frame over YoreNet",
  async () => {
    const child = new URL("./remote-desktop-peer-child.ts", import.meta.url).pathname;
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: new URL("../../", import.meta.url).pathname,
        env: process.env,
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
    }
  },
  120_000,
);
