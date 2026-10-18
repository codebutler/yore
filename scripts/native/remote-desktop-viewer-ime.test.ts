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
  "native Remote Desktop viewer forwards SDL IME preedit, commit and cancel to a native host",
  async () => {
    const child = new URL("./remote-desktop-viewer-ime-child.ts", import.meta.url).pathname;
    const shared = await mkdtemp(join(tmpdir(), "yore-rd-viewer-ime-"));
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: new URL("../../", import.meta.url).pathname,
        env: { ...process.env, YORE_RD_IME_COORD_FILE: join(shared, "editor.json") },
        stdout: "inherit",
        stderr: "inherit",
      });
    const host = launch("host");
    try {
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
