import { bindDesktopWindowSystem, createDesktopWindowSystem } from "./desktop-window-binding.ts";
import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import {
  applyWindowFrameDetach,
  registerWindowFrameDetachBridge,
} from "../../../platform/renderer/dom/window-frame-renderer.ts";
import { windowHandle } from "../../../platform/renderer/dom/window.ts";
import { on } from "../../bus.ts";
import { TOPIC_WINDOW_CLOSED, type WindowClosedSettlement } from "./window-close-events.ts";
import {
  bindWindowFrame,
  browserDesktopPolicy,
  registerSemanticWindow,
} from "../../../../shell/browser-window-composition.ts";

test("adapter disconnect simulation settles once after the Recording mount is disposed", () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const observerDescriptor = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { body: {} },
  });
  Object.defineProperty(globalThis, "MutationObserver", {
    configurable: true,
    value: FakeMutationObserver,
  });

  const elementState = { isConnected: true };
  const element = elementState as unknown as HTMLElement;
  const frame = windowHandle(element);
  const { environment, renderer, scheduler } = recordingEnvironment();
  const windows = createDesktopWindowSystem(scheduler);
  const releaseWindows = bindDesktopWindowSystem(windows);
  const appWindow = new Window({ frame: { name: "Probe" } });
  const mounted = environment.mount(appWindow);
  appWindow.configure({ app: "probe" });
  registerSemanticWindow(appWindow, frame);
  frame.onDisconnect(() => mounted.dispose());
  registerWindowFrameDetachBridge(browserDesktopPolicy.detach);
  bindWindowFrame(appWindow, frame);

  const settlements: Array<{ lifecycle: string; roots: number; unmounts: number }> = [];
  const stop = on<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) => {
    settlements.push({
      lifecycle: settlement.window.lifecycle,
      roots: environment.mountedRoots,
      unmounts: renderer.unmounts.length,
    });
  });

  try {
    applyWindowFrameDetach(element);
    expect(settlements).toEqual([]);

    elementState.isConnected = false;
    frame._sweepDisconnect();
    frame._sweepDisconnect();

    expect(settlements).toEqual([{ lifecycle: "disposed", roots: 0, unmounts: 1 }]);
  } finally {
    stop();
    windows.dispose();
    releaseWindows();
    environment.dispose();
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    else Reflect.deleteProperty(globalThis, "document");
    if (observerDescriptor)
      Object.defineProperty(globalThis, "MutationObserver", observerDescriptor);
    else Reflect.deleteProperty(globalThis, "MutationObserver");
  }
});
