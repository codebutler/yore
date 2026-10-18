#!/usr/bin/env bun
/** One native desktop process in the native↔native Remote Desktop journey. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";
import { createNativeStorage } from "./desktop.ts";
import type { RemoteDesktopDirectory } from "../../sdk/net/remote-desktop.ts";

const role = process.argv[2];
const library = process.env.YORE_SKIA_FFI_LIBRARY;
if ((role !== "host" && role !== "client") || !library)
  throw new Error("Usage: YORE_SKIA_FFI_LIBRARY=… bun remote-desktop-peer-child.ts host|client");

const profile = await mkdtemp(join(tmpdir(), `yore-rd-native-${role}-`));
const preferences = createNativeStorage(profile);
preferences.local.set("yore.saver.disabled", "1");
preferences.local.set("yore.welcome.disabled", "1");
preferences.dispose();
const journey = await startPageJourney(library, `remote-desktop-${role}`, { profile });
let directory: RemoteDesktopDirectory | null = null;
try {
  if (role === "host") {
    const { setRemoteDesktopEnabled } = await import("../../sdk/system/remote-desktop.ts");
    setRemoteDesktopEnabled(true);
    console.log("READY host");
    await journey.until(
      "native viewer consent",
      () => !!journey.find((content) => content.text === "Allow viewing")?.rect,
      30_000,
    );
    const button = journey.find((content) => content.text === "Allow viewing")!.rect!;
    const x = button.left + button.width / 2;
    const y = button.top + button.height / 2;
    for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
    console.log("APPROVED host");
    await Bun.sleep(7000);
  } else {
    directory = await (
      await import("../../sdk/net/remote-desktop.ts")
    ).RemoteDesktopDirectory.open();
    console.log("READY client");
    const deadline = performance.now() + 30_000;
    let host = directory.hosts.find((entry) => entry.name === "Page Test");
    while (!host && performance.now() < deadline) {
      await Bun.sleep(100);
      host = directory.hosts.find((entry) => entry.name === "Page Test");
    }
    if (!host) throw new Error("Native client did not discover native host");
    let resolveFrame!: (frame: {
      pixels: { width: number; height: number; data: Uint8ClampedArray };
    }) => void;
    const frame = new Promise<{
      pixels: { width: number; height: number; data: Uint8ClampedArray };
    }>((resolve) => {
      resolveFrame = resolve;
    });
    const connection = await directory.connect(host, resolveFrame, () => {});
    try {
      const received = await Promise.race([
        frame,
        Bun.sleep(30_000).then(() => {
          throw new Error("Native client did not receive native host pixels");
        }),
      ]);
      if (
        received.pixels.width < 1 ||
        received.pixels.height < 1 ||
        received.pixels.data.length !== received.pixels.width * received.pixels.height * 4 ||
        !received.pixels.data.some((byte) => byte !== 0)
      )
        throw new Error("Native client received an invalid frame");
      console.log(`FRAME ${received.pixels.width}x${received.pixels.height}`);
    } finally {
      connection.close();
    }
  }
} finally {
  console.log(`CLEANUP ${role} begin`);
  directory?.close();
  console.log(`CLEANUP ${role} directory`);
  await journey.dispose();
  console.log(`CLEANUP ${role} desktop`);
  await rm(profile, { recursive: true, force: true });
  console.log(`CLEANUP ${role} profile`);
}
// The network stack retains relay WebSockets for reuse in a full desktop
// process. This disposable acceptance child has completed its teardown.
process.exit(0);
