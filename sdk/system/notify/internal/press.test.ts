import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { CORE_FONT_ASSETS } from "../../../platform/font-assets.ts";
import { DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE } from "../../../platform/desktop-input-routing.ts";
import { createSkiaDesktopEnvironment } from "../../../platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { required } from "../../../std/testing/required.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { DesktopInputRouter } from "../../windows/internal/desktop-input-router.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { notifyGuest } from "./guest.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a notice's button is pressed on the canvas desktop", async () => {
  const owner = recordingEnvironment(400);
  const { geometry: _geometry, ...services } = owner.environment.services;
  const font = readFileSync(new URL(`../../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url));
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: { ownership: "supplied", value: required(kit.MakeSurface(400, 300), "surface") },
      surfacePixels: { width: 400, height: 300 },
      geometry: { width: 400, height: 300, scale: 1 },
    },
    text: { ownership: "supplied", value: new SkiaText(kit, { ui: new Uint8Array(font) }) },
    services: { ownership: "supplied", value: services },
  });
  const release = installDesktopEnvironment(host.environment);
  const nothing = () => {};
  const windows = new DesktopWindowSystem(owner.scheduler, {
    windowsChanged: nothing,
    windowOpened: nothing,
    windowClosing: nothing,
    windowClosed: nothing,
  });
  const router = new DesktopInputRouter(
    host.inputRoots,
    windows,
    DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  );
  try {
    const pressed: number[] = [];
    const closed: number[] = [];
    notifyGuest(
      "Hello",
      { title: "T", actions: ["OK"], timeout: 0 },
      (index) => pressed.push(index),
      (why) => closed.push(why),
    );
    // It fades in, then it is at rest.
    for (let i = 0; i < 30; i++) {
      owner.scheduler.advance(16);
      owner.scheduler.flush();
    }
    const admission = { current: () => true };
    const at = (type: "down" | "up", x: number, y: number) =>
      router.pointer(
        {
          type,
          x,
          y,
          button: 0,
          buttons: type === "down" ? 1 : 0,
          pointerId: 1,
          primary: true,
          pointerType: "mouse",
        },
        admission,
      );
    const click = (x: number, y: number) => {
      at("down", x, y);
      at("up", x, y);
    };
    // Beside the notice, the stack takes nothing.
    click(40, 235);
    expect([pressed, closed]).toEqual([[], []]);
    click(355, 235);
    expect([pressed, closed]).toEqual([[0], [2]]);
  } finally {
    // Its fade out ends, and the stack goes with it.
    await Bun.sleep(250);
    router.dispose();
    release();
  }
});
