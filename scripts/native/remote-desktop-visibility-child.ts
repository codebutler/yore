#!/usr/bin/env bun
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
/** Real native window minimization during an attended Remote Desktop session. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";
import { createNativeStorage } from "./desktop.ts";

const role = process.argv[2];
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const coordinateFile = process.env.YORE_RD_VISIBILITY_COORD_FILE;
if ((role !== "host" && role !== "client") || !library || !coordinateFile)
  throw new Error(
    "Usage: YORE_RD_VISIBILITY_COORD_FILE=… bun remote-desktop-visibility-child.ts host|client",
  );

const marker = (suffix: string) => readFile(`${coordinateFile}.${suffix}`, "utf8").catch(() => "");
const profile = await mkdtemp(join(tmpdir(), `yore-rd-visibility-${role}-`));
const preferences = createNativeStorage(profile);
preferences.local.set("yore.saver.disabled", "1");
preferences.local.set("yore.welcome.disabled", "1");
preferences.dispose();
const journey = await startPageJourney(library, `remote-desktop-visibility-${role}`, {
  profile,
  bootUser: role === "host" ? "Visibility Host" : "Visibility Client",
});
const click = (rect: { left: number; top: number; width: number; height: number }) => {
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
};

try {
  if (role === "host") {
    const { setRemoteDesktopEnabled, remoteDesktopAvailability } =
      await import("../../sdk/system/remote-desktop.ts");
    const { activeRemoteDesktopSession } = await import("../../sdk/net/remote-desktop-host.ts");
    setRemoteDesktopEnabled(true);
    await journey.until(
      "first native viewing request",
      () => !!journey.find((content) => content.text === "Allow viewing")?.rect,
      30_000,
    );
    click(
      requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Allow viewing"),
          'Expected fixture value: journey.find((content) => content.text === "Allow viewing")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Allow viewing")!.rect',
      ),
    );
    await journey.until(
      "native control request",
      () => !!journey.find((content) => content.text === "Allow control")?.rect,
      30_000,
    );
    click(
      requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Allow control"),
          'Expected fixture value: journey.find((content) => content.text === "Allow control")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Allow control")!.rect',
      ),
    );
    await journey.until("host control grant", () => activeRemoteDesktopSession()?.control === true);
    await Bun.write(`${coordinateFile}.host-control`, "1");
    await journey.until(
      "native window minimized",
      () => journey.desktop.renderer.window.poll().hidden,
      30_000,
    );
    await journey.until(
      "host sharing stopped",
      () => activeRemoteDesktopSession() === null,
      10_000,
    );
    if (remoteDesktopAvailability() !== "hidden")
      throw new Error("Native host did not report hidden sharing availability");
    await Bun.write(`${coordinateFile}.host-hidden`, "1");
    await journey.until(
      "native window restored",
      () => !journey.desktop.renderer.window.poll().hidden,
      30_000,
    );
    await journey.until(
      "fresh native viewing request",
      () => !!journey.find((content) => content.text === "Allow viewing")?.rect,
      30_000,
    );
    click(
      requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Allow viewing"),
          'Expected fixture value: journey.find((content) => content.text === "Allow viewing")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Allow viewing")!.rect',
      ),
    );
    await journey.until(
      "fresh native frame received",
      async () => (await marker("reconnected")) === "1",
      30_000,
    );
    console.log("NATIVE HOST hidden session ended and fresh viewing approved");
  } else {
    const { RemoteDesktopDirectory } = await import("../../sdk/net/remote-desktop.ts");
    const directory = await RemoteDesktopDirectory.open();
    try {
      await journey.until(
        "native host discovery",
        () => directory.hosts.some((host) => host.name === "Visibility Host"),
        30_000,
      );
      const host = requiredFixtureValue(
        directory.hosts.find((entry) => entry.name === "Visibility Host"),
        'Expected fixture value: directory.hosts.find((entry) => entry.name === "Visibility Host")',
      );
      let frames = 0;
      let closedReason: string | null = null;
      const readClosedReason = (): string | null => closedReason;
      const connection = await directory.connect(
        host,
        () => frames++,
        (reason) => {
          closedReason = reason;
        },
      );
      try {
        await journey.until("first native host frame", () => frames > 0, 30_000);
        if (!connection.requestControl())
          throw new Error("Native client could not request control");
        await journey.until("native control grant", () => connection.control, 30_000);
        await Bun.write(`${coordinateFile}.client-control`, "1");
        await journey.until("host-minimize disconnect", () => closedReason !== null, 30_000);
        await journey.until(
          "host advertisement withdrawal",
          () => !directory.hosts.some((entry) => entry.pubkey === host.pubkey),
          10_000,
        );
        if (
          connection.control ||
          (readClosedReason() !== "Host ended sharing" &&
            readClosedReason() !== "Host disconnected")
        )
          throw new Error(`Native control survived host minimization: ${String(closedReason)}`);
        await Bun.write(`${coordinateFile}.client-closed`, "1");
      } finally {
        connection.close();
      }
      await journey.until("host restoration", async () => (await marker("resume")) === "1", 30_000);
      await journey.until(
        "native host re-advertisement",
        () => directory.hosts.some((entry) => entry.pubkey === host.pubkey),
        30_000,
      );
      // The host limits repeated requests from one peer to one per five seconds.
      await Bun.sleep(5_100);
      let newFrames = 0;
      const second = await directory.connect(
        requiredFixtureValue(
          directory.hosts.find((entry) => entry.pubkey === host.pubkey),
          "Expected fixture value: directory.hosts.find((entry) => entry.pubkey === host.pubkey)",
        ),
        () => newFrames++,
        () => {},
      );
      try {
        await journey.until("fresh approved native frame", () => newFrames > 0, 30_000);
        await Bun.write(`${coordinateFile}.reconnected`, "1");
        console.log("NATIVE CLIENT fresh approval delivered a new frame");
      } finally {
        second.close();
      }
    } finally {
      directory.close();
    }
  }
} finally {
  await journey.dispose();
  await rm(profile, { recursive: true, force: true });
}
// The production desktop keeps relay sockets for later sessions. This
// disposable acceptance process has completed its owned desktop teardown.
process.exit(0);
