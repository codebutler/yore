#!/usr/bin/env bun
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
/** Drive the real native viewer's SDL text input against a second native host. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageJourney, TEXT_EDITING, TEXT_INPUT } from "./page-journey.ts";
import { createNativeStorage } from "./desktop.ts";

const role = process.argv[2];
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const coordinateFile = process.env.YORE_RD_IME_COORD_FILE;
if ((role !== "host" && role !== "client") || !library || !coordinateFile)
  throw new Error(
    "Usage: YORE_SKIA_FFI_LIBRARY=… bun remote-desktop-viewer-ime-child.ts host|client",
  );

type Rect = { left: number; top: number; width: number; height: number };
type EditorPoint = {
  x: number;
  y: number;
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
};

const profile = await mkdtemp(join(tmpdir(), `yore-rd-ime-${role}-`));
const preferences = createNativeStorage(profile);
preferences.local.set("yore.saver.disabled", "1");
preferences.local.set("yore.welcome.disabled", "1");
preferences.dispose();
const journey = await startPageJourney(library, `remote-desktop-ime-${role}`, {
  profile,
  bootUser: role === "host" ? "IME Host" : "IME Viewer",
});
const click = (rect: Rect) => {
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
};
const marker = (suffix: string) => readFile(`${coordinateFile}.${suffix}`, "utf8").catch(() => "");
try {
  if (role === "host") {
    (await import("../../sdk/system/remote-desktop.ts")).setRemoteDesktopEnabled(true);
    console.log("IME HOST ready");
    await journey.until(
      "native viewer's viewing request",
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
    await journey.openPage("/Home/Documents/Remote IME.page", "<p></p>");
    const caret = await journey.pointAt(0);
    const geometry = journey.desktop.renderer.window.poll().geometry;
    await Bun.write(
      coordinateFile,
      JSON.stringify({
        ...caret,
        width: geometry.surfacePixels.width,
        height: geometry.surfacePixels.height,
        logicalWidth: geometry.geometry.width,
        logicalHeight: geometry.geometry.height,
      } satisfies EditorPoint),
    );
    console.log("IME HOST editor ready");
    await journey.until(
      "native viewer's control request",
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
      "viewer SDL preedit on host",
      () =>
        journey.desktop.renderer.host.renderer.editingTarget()?.composing === true &&
        journey.read("read-html") === "<p></p>",
      30_000,
    );
    await Bun.write(`${coordinateFile}.preedit`, "1");
    console.log("IME HOST preedit received");
    await journey.until(
      "viewer SDL IME commit on host",
      () =>
        journey.desktop.renderer.host.renderer.editingTarget()?.composing === false &&
        journey.read("read-html") === "<p>日本</p>",
      30_000,
    );
    await Bun.write(`${coordinateFile}.commit`, "1");
    console.log("IME HOST commit received");
    await journey.until(
      "viewer SDL second preedit on host",
      () => journey.desktop.renderer.host.renderer.editingTarget()?.composing === true,
      10_000,
    );
    await Bun.write(`${coordinateFile}.second-preedit`, "1");
    await journey.until(
      "viewer SDL cancelled composition on host",
      () =>
        journey.desktop.renderer.host.renderer.editingTarget()?.composing === false &&
        journey.read("read-html") === "<p>日本</p>",
      10_000,
    );
    await Bun.write(`${coordinateFile}.cancel`, "1");
    console.log("IME HOST cancelled composition");
    await journey.until(
      "viewer observed IME commit",
      async () => (await marker("seen")) === "1",
      10_000,
    );
  } else {
    await (await import("../../sdk/system/apps.ts")).openApp("porthole");
    await journey.until(
      "native viewer discovers IME host",
      () => !!journey.find((content) => content.text === "IME Host")?.rect,
      30_000,
    );
    click(
      requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "IME Host"),
          'Expected fixture value: journey.find((content) => content.text === "IME Host")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "IME Host")!.rect',
      ),
    );
    await journey.until(
      "native viewer receives host frame",
      () =>
        !!journey.find(
          (content) => typeof content.text === "string" && /frame \d+/.test(content.text),
        ),
      30_000,
    );
    await journey.until(
      "host editor geometry",
      async () => !!(await readFile(coordinateFile, "utf8").catch(() => "")),
      30_000,
    );
    await journey.until(
      "native viewer control action",
      () => !!journey.find((content) => content.tooltip === "Request control")?.rect,
      10_000,
    );
    click(
      requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.tooltip === "Request control"),
          'Expected fixture value: journey.find((content) => content.tooltip === "Request control")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.tooltip === "Request control")!.rect',
      ),
    );
    await journey.until(
      "native viewer control grant",
      () => !!journey.find((content) => content.tooltip === "Release control")?.rect,
      30_000,
    );
    const point = JSON.parse(await readFile(coordinateFile, "utf8")) as EditorPoint;
    const canvas = journey.find((content) => !!content.canvasSurface)?.rect;
    if (!canvas) throw new Error("Native viewer Canvas is unavailable");
    const scale = Math.min(canvas.width / point.width, canvas.height / point.height);
    const imageWidth = point.width * scale;
    const imageHeight = point.height * scale;
    const x =
      canvas.left + (canvas.width - imageWidth) / 2 + (point.x / point.logicalWidth) * imageWidth;
    const y =
      canvas.top +
      (canvas.height - imageHeight) / 2 +
      (point.y / point.logicalHeight) * imageHeight;
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw new Error("Invalid remote editor projection");
    for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
    journey.focusWindow();
    journey.text(TEXT_EDITING, "にほ", 0);
    await journey.until(
      "host receives SDL preedit",
      async () => (await marker("preedit")) === "1",
      30_000,
    );
    journey.text(TEXT_INPUT, "日本");
    await journey.until(
      "host receives SDL IME commit",
      async () => (await marker("commit")) === "1",
      30_000,
    );
    journey.text(TEXT_EDITING, "次", 0);
    await journey.until(
      "host receives second SDL preedit",
      async () => (await marker("second-preedit")) === "1",
      10_000,
    );
    journey.text(TEXT_EDITING, "", 0);
    await journey.until(
      "host cancels SDL composition",
      async () => (await marker("cancel")) === "1",
      10_000,
    );
    await Bun.write(`${coordinateFile}.seen`, "1");
    console.log("IME VIEWER SDL preedit, commit and cancellation delivered");
  }
} finally {
  await journey.dispose();
  await rm(profile, { recursive: true, force: true });
}
// The production process retains relay sockets for later sessions. This
// disposable child has finished its acceptance journey.
process.exit(0);
