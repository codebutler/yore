import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { Button, Window } from "../../../gui/toolkit.ts";
import type { DesktopKeyboardIngress } from "../../../platform/desktop-input-routing.ts";
import { createSkiaDesktopEnvironment } from "../../../platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { CORE_FONT_ASSETS } from "../../../platform/font-assets.ts";
import { DesktopInputRouter } from "./desktop-input-router.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function key(kind: "down" | "up") {
  return {
    kind,
    key: " ",
    code: "Space",
    keyCode: 32,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  } as const;
}

test("desktop recovery fail-closes a same-widget key reacquired by real renderer cleanup", async () => {
  const servicesOwner = recordingEnvironment(160);
  const { geometry: _geometry, ...services } = servicesOwner.environment.services;
  const surface = requireFixture(kit.MakeSurface(160, 100), "Skia surface");
  const uiFont = new Uint8Array(
    readFileSync(new URL(`../../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
  );
  const text = new SkiaText(kit, { ui: uiFont });
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: { ownership: "supplied", value: surface },
      surfacePixels: { width: 160, height: 100 },
      geometry: { width: 160, height: 100, scale: 1 },
    },
    text: { ownership: "supplied", value: text },
    services: { ownership: "supplied", value: services },
  });
  const windows = new DesktopWindowSystem(servicesOwner.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const ingress: DesktopKeyboardIngress = {
    dispatch: (sample) =>
      servicesOwner.keyboard.dispatch({
        ...sample,
        ...sample.modifiers,
        inText: false,
        preventDefault() {},
        stopPropagation() {},
        consume() {},
      }),
    captureCancellation: () => servicesOwner.keyboard.captureCancellation(),
  };
  const router = new DesktopInputRouter(host.inputRoots, windows, ingress);
  const button = new Button("Go").w(40).h(24);
  const window = new Window({
    frame: {
      name: "recovery-key-window",
      width: 100,
      height: 80,
      noTitlebar: true,
      noResize: true,
    },
  }).child(button);
  const focus: boolean[] = [];
  let reacquire = false;
  button.onFocusEvent((event) => {
    focus.push(event.focused);
    if (!event.focused && reacquire) {
      button.focus();
      servicesOwner.keyboard.dispatch(key("down"));
    }
  });
  const mount = host.environment.mount(window);
  try {
    window.reveal(false).selectInputLead(true);
    button.focus();
    servicesOwner.keyboard.dispatch(key("down"));
    const tree = host.renderer.tree(window.frameId());
    const originalOperation = tree.inputs.heldKeyOperations(button.id)[0].operation;

    // DesktopInputRoots.snapshot is a callback-free identity/order capture.
    const focusBeforeSnapshot = [...focus];
    host.inputRoots.snapshot();
    expect(focus).toEqual(focusBeforeSnapshot);

    reacquire = true;
    router.recoverGeometry(() => {});

    // Renderer-cleanup acquisitions are deliberately canceled before the old
    // broker finisher. No live sequence may retain its retired operation.
    expect(focus).toEqual([true, false, true]);
    expect(tree.focus).toBe(button.id);
    expect(tree.keyPressed).toBeNull();
    expect(tree.inputs.heldKeyOperations(button.id)).toEqual([]);
    expect(servicesOwner.keyboard.activeSequenceCount).toBe(0);

    servicesOwner.keyboard.dispatch(key("down"));
    expect(tree.keyPressed).toBe(button.id);
    expect(tree.inputs.heldKeyOperations(button.id)).toHaveLength(1);
    expect(tree.inputs.heldKeyOperations(button.id)[0].operation).not.toBe(originalOperation);
    expect(servicesOwner.keyboard.activeSequenceCount).toBe(1);

    servicesOwner.keyboard.dispatch(key("up"));
    expect(servicesOwner.keyboard.activeSequenceCount).toBe(0);
  } finally {
    router.dispose();
    mount.dispose();
    windows.dispose();
    host.dispose();
    text.dispose();
    surface.dispose();
    servicesOwner.environment.dispose();
  }
});
