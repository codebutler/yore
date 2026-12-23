import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindDesktopWindowSystem } from "./desktop-window-binding.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { createDesktopWindowMounts } from "./browser-window-mounts.ts";
import { environmentRootHost } from "./semantic-window-mounts.ts";

/** A desktop at device scale `scale`, with a group lead and one docked member. */
async function cluster(scale: number) {
  const host = recordingWindowEnvironment(1024, 720);
  const geometry = host.environment.services.geometry;
  const read = geometry.read.bind(geometry);
  Object.defineProperty(geometry, "read", { value: () => ({ ...read(), scale }) });
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const unbind = bindDesktopWindowSystem(system);
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  const lead = await mounts.mountWindow(
    {
      app: "probe",
      title: "Lead",
      group: "probe",
      groupLead: true,
      width: 300,
      height: 201,
      body: new Box(),
    },
    null,
  );
  const member = await mounts.mountWindow(
    {
      app: "probe",
      title: "Tools",
      group: "probe",
      dockTo: "Lead",
      dockSide: "bottom",
      width: 300,
      height: 100,
      body: new Box(),
    },
    null,
  );
  const { reflowCluster } = await import("./cluster.ts");
  lead.setGeometry({ left: 100, top: 100 });
  reflowCluster("probe");
  const id = frameSystem(lead).frameId();
  const tree = requiredFixtureValue(
    host.renderer.mounts.find((mounted) => mounted.root.id === id),
    "Expected fixture value in cluster-drag.test.ts",
  );
  const emit = (event: Parameters<typeof tree.events>[0] extends infer E ? E : never) =>
    host.renderer.emit(event, tree);
  return {
    system,
    lead,
    member,
    id,
    emit,
    dispose() {
      member.dispose();
      lead.dispose();
      mounts.dispose();
      system.dispose();
      unbind();
      host.environment.dispose();
    },
  };
}

const onDeviceGrid = (value: number, scale: number) =>
  Math.abs(value * scale - Math.round(value * scale)) < 1e-9;

for (const [label, environmentScale] of [
  ["", 1.5],
  // The lead's renderer places its steps at its own scale (the DOM's
  // devicePixelRatio, Skia's target scale), which the drag carries; the
  // member follows that, not another reading of the environment.
  [" (the drag's scale, not the environment's)", 1],
] as const)
  test(`a carried member lands on the device grid at every step and on whole CSS px when it settles${label}`, async () => {
    await carriedMember(environmentScale);
  });

async function carriedMember(environmentScale: number) {
  const scale = 1.5;
  const c = await cluster(environmentScale);
  try {
    // An odd CSS px offset from the lead (a member a user nudged, or one at
    // a stored position): the lead's device-pixel steps put it between
    // device pixels at scale 1.5.
    const docked = c.member.frame();
    c.member.setGeometry({ left: docked.left + 1, top: docked.top + 1 });
    const start = c.member.frame();
    const frame = c.lead.frame();
    expect(onDeviceGrid(frame.left, scale) && onDeviceGrid(frame.top, scale)).toBe(true);
    c.emit({
      type: "window-frame",
      id: c.id,
      event: { type: "drag-start", gesture: { pointer: { x: 110, y: 110 }, frame } },
    });
    for (const steps of [1, 2, 3, 4, 5, 7]) {
      const delta = { x: steps / scale, y: -steps / scale };
      c.emit({
        type: "window-frame",
        id: c.id,
        event: { type: "drag-move", gesture: { frame, delta, scale } },
      });
      const member = c.member.frame();
      expect(onDeviceGrid(member.left, scale)).toBe(true);
      expect(onDeviceGrid(member.top, scale)).toBe(true);
      // Within half a device pixel of where the lead's delta puts it.
      expect(Math.abs(member.left - (start.left + delta.x))).toBeLessThanOrEqual(
        0.5 / scale + 1e-9,
      );
      expect(Math.abs(member.top - (start.top + delta.y))).toBeLessThanOrEqual(0.5 / scale + 1e-9);
    }
    c.emit({
      type: "window-frame",
      id: c.id,
      event: {
        type: "drag-end",
        gesture: { frame: { ...frame, left: frame.left + 5, top: frame.top - 3 } },
      },
    });
    expect(c.member.frame()).toMatchObject({ left: start.left + 5, top: start.top - 3 });
  } finally {
    c.dispose();
  }
}

test("a window that joins the active one's group looks active with it, and leaves it on its own", async () => {
  const c = await cluster(1);
  const { joinWindowGroup, leaveWindowGroup } = await import("./cluster.ts");
  try {
    const active = () => [c.lead, c.member].map((win) => frameSystem(win).frameState().active);
    for (const win of [c.lead, c.member]) leaveWindowGroup(win);
    c.system.bringToFront(c.member);
    expect(active()).toEqual([false, true]);
    const place = {
      group: "other",
      side: "bottom",
      align: "start",
      fitHeight: false,
      fitWidth: true,
    } as const;
    joinWindowGroup(c.member, { ...place, name: "Tools", lead: false, dockTo: "Lead" });
    joinWindowGroup(c.lead, { ...place, name: "Lead", lead: true, dockTo: null });
    expect(active()).toEqual([true, true]);
    expect(c.system.inputLead()).toBe(c.member);
    // Its program is gone: the others neither go with it nor hold it back.
    leaveWindowGroup(c.lead);
    const closing = c.system.prepareDetach(c.lead);
    expect(closing).not.toBeNull();
    expect(frameSystem(c.member).frameState().closed).toBe(false);
  } finally {
    c.dispose();
  }
});
