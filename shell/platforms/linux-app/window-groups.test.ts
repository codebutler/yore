import { expect, test } from "bun:test";
import { widgetKernel } from "../../../sdk/gui/internal/widget-kernel-access.ts";
import { windowFrameNode } from "../../../sdk/gui/internal/window-frame/frame-node.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { Box } from "../../../sdk/gui/toolkit.ts";
import type {
  DBusCall,
  DBusConnection,
  DBusMatch,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { emit } from "../../../sdk/system/bus.ts";
import { createDesktopWindowMounts } from "../../../sdk/system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../../sdk/system/windows/internal/index.ts";
import { environmentRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { groupWindows } from "./window-groups.ts";

test("the desktop is told of a group, and says which edges its windows draw", async () => {
  const { environment, scheduler } = recordingWindowEnvironment(1024, 720);
  const system = new DesktopWindowSystem(scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const unbind = bindDesktopWindowSystem(system);
  const mounts = createDesktopWindowMounts({
    environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(environment),
  });
  const calls: DBusCall[] = [];
  let hear: (message: { body: unknown[] }) => void = () => {};
  const bus = {
    call(call: DBusCall) {
      calls.push(call);
      return Promise.resolve([]);
    },
    subscribe(match: DBusMatch, listener: typeof hear) {
      expect(match.member).toBe("EdgeCovered");
      hear = listener;
      return () => {};
    },
  } as unknown as DBusConnection;
  const stop = groupWindows(() => Promise.resolve(bus));
  const member = await mounts.mountWindow(
    {
      app: "probe",
      title: "List",
      group: "probe",
      dockTo: "Lead",
      dockSide: "bottom",
      width: 300,
      height: 100,
      body: new Box(),
    },
    null,
  );
  try {
    emit(TOPIC_WINDOWS_CHANGED);
    emit(TOPIC_WINDOWS_CHANGED);
    await new Promise((done) => setTimeout(done, 0));
    expect(calls.map(({ member: asked, body }) => [asked, body?.[0], body?.[2]])).toEqual([
      ["GroupWindow", "List", "probe"],
    ]);
    const top = () => widgetKernel(windowFrameNode(member)).state.paint.borderTop;
    const drawn = top();
    hear({ body: [process.pid + 1, "List", "bottom"] });
    expect(top()).toEqual(drawn);
    hear({ body: [process.pid, "List", "bottom"] });
    expect(top()).toMatchObject({ width: 0 });
    hear({ body: [process.pid, "List", ""] });
    expect(top()).toEqual(drawn);
  } finally {
    stop();
    member.dispose();
    mounts.dispose();
    system.dispose();
    unbind();
    environment.dispose();
  }
});
