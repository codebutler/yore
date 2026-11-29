#!/usr/bin/env bun
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
/** One peer in the native viewer window minimize/restore acceptance journey. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";
import { createNativeStorage } from "./desktop.ts";

const role = process.argv[2];
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const coordinateFile = process.env.YORE_RD_VIEWER_VISIBILITY_COORD_FILE;
if ((role !== "host" && role !== "client") || !library || !coordinateFile)
  throw new Error(
    "Usage: YORE_RD_VIEWER_VISIBILITY_COORD_FILE=… bun remote-desktop-viewer-visibility-child.ts host|client",
  );

const marker = (suffix: string) => readFile(`${coordinateFile}.${suffix}`, "utf8").catch(() => "");
const profile = await mkdtemp(join(tmpdir(), `yore-rd-viewer-visibility-${role}-`));
const preferences = createNativeStorage(profile);
preferences.local.set("yore.saver.disabled", "1");
preferences.local.set("yore.welcome.disabled", "1");
preferences.dispose();
const journey = await startPageJourney(library, `remote-desktop-viewer-visibility-${role}`, {
  profile,
  bootUser: role === "host" ? "Viewer Visibility Host" : "Viewer Visibility Client",
});
const click = (rect: { left: number; top: number; width: number; height: number }) => {
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
};
const action = (tooltip: string) => journey.find((content) => content.tooltip === tooltip)?.rect;

try {
  if (role === "host") {
    const { setRemoteDesktopEnabled } = await import("../../sdk/system/remote-desktop.ts");
    const { activeRemoteDesktopSession } = await import("../../sdk/net/remote-desktop-host.ts");
    setRemoteDesktopEnabled(true);
    await journey.until(
      "native viewer's first viewing request",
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
      "native viewer's first control request",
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
    await journey.until(
      "host grants first control",
      () => activeRemoteDesktopSession()?.control === true,
    );
    await Bun.write(`${coordinateFile}.host-control`, "1");
    await journey.until(
      "host revokes minimized viewer control while keeping viewing",
      () => activeRemoteDesktopSession()?.control === false,
      30_000,
    );
    await Bun.write(`${coordinateFile}.host-revoked`, "1");
    await journey.until(
      "native viewer's fresh control request",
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
    await journey.until(
      "host grants fresh control",
      () => activeRemoteDesktopSession()?.control === true,
    );
    await Bun.write(`${coordinateFile}.host-regained`, "1");
    await journey.until(
      "viewer acceptance finished",
      async () => (await marker("done")) === "1",
      30_000,
    );
    console.log("NATIVE HOST viewing survived client minimize; fresh control approval granted");
  } else {
    await (await import("../../sdk/system/apps.ts")).openApp("porthole");
    await journey.until(
      "native viewer discovers visibility host",
      () => !!journey.find((content) => content.text === "Viewer Visibility Host")?.rect,
      30_000,
    );
    click(
      requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Viewer Visibility Host"),
          'Expected fixture value: journey.find((content) => content.text === "Viewer Visibility Host")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Viewer Visibility Host")!.rect',
      ),
    );
    await journey.until(
      "native viewer receives first host frame",
      () =>
        !!journey.find(
          (content) => typeof content.text === "string" && /frame \d+/.test(content.text),
        ),
      30_000,
    );
    await journey.until(
      "native viewer can request control",
      () => !!action("Request control"),
      10_000,
    );
    click(
      requiredFixtureValue(
        action("Request control"),
        'Expected fixture value: action("Request control")',
      ),
    );
    await journey.until(
      "native viewer receives control",
      () => !!action("Release control"),
      30_000,
    );
    await Bun.write(`${coordinateFile}.client-control`, "1");
    await journey.until(
      "native viewer OS window minimized",
      () => journey.desktop.renderer.window.poll().hidden,
      30_000,
    );
    await journey.until(
      "native viewer returns to view-only mode",
      () => !!action("Request control") && !action("Release control"),
      30_000,
    );
    if (
      !journey.find(
        (content) =>
          typeof content.text === "string" && /^Viewing(?: remote desktop| ·)/.test(content.text),
      )
    )
      throw new Error("Native viewer lost its view-only session on minimize");
    await Bun.write(`${coordinateFile}.client-view-only`, "1");
    await journey.until(
      "native viewer OS window restored",
      () => !journey.desktop.renderer.window.poll().hidden,
      30_000,
    );
    await journey.until("resume accepted", async () => (await marker("resume")) === "1", 30_000);
    // A host accepts another control request from the same peer after five seconds.
    await Bun.sleep(5_100);
    click(
      requiredFixtureValue(
        action("Request control"),
        'Expected fixture value: action("Request control")',
      ),
    );
    await journey.until(
      "native viewer receives fresh control",
      () => !!action("Release control"),
      30_000,
    );
    await Bun.write(`${coordinateFile}.client-regained`, "1");
    await journey.until(
      "host observed fresh grant",
      async () => (await marker("host-regained")) === "1",
      30_000,
    );
    console.log("NATIVE VIEWER minimized to view-only and regained control after fresh consent");
  }
} finally {
  await journey.dispose();
  await rm(profile, { recursive: true, force: true });
}
// The production desktop keeps relay sockets for later sessions. This
// disposable acceptance process has completed its owned desktop teardown.
process.exit(0);
