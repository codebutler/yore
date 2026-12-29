import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box, type Window } from "../../../gui/toolkit.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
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
  const treeOf = (frame: typeof id) =>
    requiredFixtureValue(
      host.renderer.mounts.find((mounted) => mounted.root.id === frame),
      "Expected fixture value in cluster-drag.test.ts",
    );
  const tree = treeOf(id);
  const emit = (
    event: Parameters<typeof tree.events>[0] extends infer E ? E : never,
    on: typeof tree = tree,
  ) => host.renderer.emit(event, on);
  return {
    treeOf,
    mount: (options: Omit<Parameters<typeof mounts.mountWindow>[0], "body">) =>
      mounts.mountWindow({ ...options, body: new Box() }, null),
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

const topEdge = (win: Window) => widgetKernel(windowFrameNode(win)).state.paint.borderTop;

test("a window another desktop docks draws its edges as that says", async () => {
  const c = await cluster(1);
  try {
    // Docked under the lead, whose edge stands for its own.
    expect(topEdge(c.member)).toMatchObject({ width: 0 });
    const { coverEdgeAsDocked, reflowCluster } = await import("./cluster.ts");
    coverEdgeAsDocked(c.member, null);
    // The frame's own edge again.
    expect(topEdge(c.member)).toBeUndefined();
    // Where its own process would have it lie no longer counts.
    reflowCluster("probe");
    expect(topEdge(c.member)).toBeUndefined();
    coverEdgeAsDocked(c.member, "bottom");
    expect(topEdge(c.member)).toMatchObject({ width: 0 });
  } finally {
    c.dispose();
  }
});

test("a program is told the edge its window's neighbor draws, and when it is torn off", async () => {
  const c = await cluster(1);
  try {
    const { joinWindowGroup } = await import("./cluster.ts");
    const guest = await c.mount({ app: "guest", title: "Guest", width: 300, height: 100 });
    const heard: unknown[] = [];
    const place = {
      name: "Guest",
      group: "probe",
      lead: false,
      dockTo: "Tools",
      side: "bottom",
      align: "start",
      fitHeight: false,
      fitWidth: true,
    } as const;
    joinWindowGroup(guest, place, (side) => heard.push(side));
    expect(heard).toEqual(["bottom"]);
    const id = frameSystem(guest).frameId();
    const tree = c.treeOf(id);
    const gesture = { pointer: { x: 110, y: 310 }, frame: guest.frame() };
    c.emit({ type: "window-frame", id, event: { type: "drag-start", gesture } }, tree);
    expect(heard).toEqual(["bottom", null]);
    guest.dispose();
  } finally {
    c.dispose();
  }
});

const besideBoth = async (c: Awaited<ReturnType<typeof cluster>>, dockFitHeight = true) => {
  const { reflowCluster } = await import("./cluster.ts");
  // As tall as Lead and Tools together, whose right edges stand for its left.
  const list = await c.mount({
    app: "probe",
    title: "List",
    group: "probe",
    dockTo: "Lead",
    dockSide: "right",
    dockFitHeight,
    width: 200,
    height: dockFitHeight ? 50 : c.lead.frame().height + c.member.frame().height,
  });
  reflowCluster("probe");
  return { list, left: () => widgetKernel(windowFrameNode(list)).state.paint.borderLeft };
};

test("a window whose neighbor is torn off draws the edge that was its neighbor's", async () => {
  const c = await cluster(1);
  try {
    const { list, left } = await besideBoth(c);
    const height = list.frame().height;
    expect(height).toBeGreaterThan(c.lead.frame().height);
    expect(left()).toMatchObject({ width: 0 });
    const id = frameSystem(c.member).frameId();
    const gesture = { pointer: { x: 110, y: 310 }, frame: c.member.frame() };
    c.emit({ type: "window-frame", id, event: { type: "drag-start", gesture } }, c.treeOf(id));
    expect(left()).toBeUndefined();
    // It stays as it is otherwise.
    expect(list.frame().height).toBe(height);
  } finally {
    c.dispose();
  }
});

test("a window whose neighbor left the group draws the edge that was its neighbor's", async () => {
  const c = await cluster(1);
  try {
    const { left } = await besideBoth(c);
    expect(left()).toMatchObject({ width: 0 });
    const { leaveWindowGroup } = await import("./cluster.ts");
    leaveWindowGroup(c.member);
    expect(left()).toBeUndefined();
  } finally {
    c.dispose();
  }
});

test("a neighbor that is closed covers no edge, and one shown again does", async () => {
  const c = await cluster(1);
  try {
    const { left } = await besideBoth(c, false);
    expect(left()).toMatchObject({ width: 0 });
    // By its own close button, and by the program (Amp's buttons).
    for (const close of [
      () => c.system.prepareClose(c.member),
      () => Promise.resolve(c.system.hideMember(c.member)),
    ]) {
      await close();
      expect(left()).toBeUndefined();
      c.system.showMember(c.member);
      expect(left()).toMatchObject({ width: 0 });
    }
  } finally {
    c.dispose();
  }
});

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
    const covered = () => {};
    joinWindowGroup(c.member, { ...place, name: "Tools", lead: false, dockTo: "Lead" }, covered);
    joinWindowGroup(c.lead, { ...place, name: "Lead", lead: true, dockTo: null }, covered);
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
