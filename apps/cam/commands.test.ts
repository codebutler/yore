import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { buildCamView, type CamViewOpts } from "./view.ts";
import { bindCameraHost } from "../../sdk/platform/camera.ts";
import { createCamDriver } from "./cam-window.ts";
import { FILTERS } from "./filters.ts";

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "cam-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "cam-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function build(calls: string[], state = { index: 1, noBg: false }) {
  return buildCamView(recordingWindow(), {
    filterIndex: () => state.index,
    noBackground: () => state.noBg,
    onFilterSelect: (i) => {
      state.index = i;
      calls.push(`filter:${String(i)}`);
    },
    onNoBackgroundToggle: () => {
      state.noBg = !state.noBg;
      calls.push("nobg");
    },
    onSnapshot: () => calls.push("snap"),
    onDetail: () => {},
    onStart: () => calls.push("start"),
  });
}

test("Cam declares its commands, an empty title list and the old toolbar as default", () => {
  const view = build([]);
  const win = view.root;
  const snap = requiredFixtureValue(
    win.command("cam.snapshot"),
    'Cam declares its commands, an empty title list and the old toolbar as default requires win.command("cam.snapshot")',
  );
  expect([snap.getLabel(), snap.getIcon(), snap.getShortcuts()]).toEqual(["SNAP", null, ["space"]]);
  expect(snap.getTooltip()).toBe("Save snapshot to Desktop");
  expect(win.command("cam.filter")?.getTooltip()).toBe("Filter");
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "cam.filter",
    "cam.snapshot",
    "flexible-space",
    "cam.detail",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["cam.detail"]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
});

test("Snapshot runs the app's snapshot", () => {
  const calls: string[] = [];
  const view = build(calls);
  requiredFixtureValue(
    view.root.command("cam.snapshot"),
    'Snapshot runs the app\'s snapshot requires view.root.command("cam.snapshot")',
  ).run();
  expect(calls).toEqual(["snap"]);
});

test("the filter command is a submenu of radio rows and a No Background check, and its label follows the filter", async () => {
  const calls: string[] = [];
  const state = { index: 1, noBg: false };
  const view = build(calls, state);
  const filter = requiredFixtureValue(
    view.root.command("cam.filter"),
    'the filter command is a submenu of radio rows and a No Background check, and its label follows the filter requires view.root.command("cam.filter")',
  );
  expect(filter.getLabel()).toBe("ASCII");
  const menu = requiredFixtureValue(
    filter.getSubmenu(),
    "the filter command is a submenu of radio rows and a No Background check, and its label follows the filter requires filter.getSubmenu()",
  );
  await sourceRows(menu);
  const rows = menu.items();
  const radios = rows.filter((r) => r.getIndicator() === "radio");
  expect(radios.map((r) => r.getText())).toEqual(FILTERS.map((f) => f.label));
  expect(radios.map((r) => r.isChecked())).toEqual(FILTERS.map((_, i) => i === 1));
  const noBg = rows[rows.length - 1];
  expect([noBg.getText(), noBg.getIndicator(), noBg.isChecked()]).toEqual([
    "No Background",
    "check",
    false,
  ]);
  radios[3].click();
  noBg.click();
  expect(calls).toEqual(["filter:3", "nobg"]);
  view.setFilterLabel("DITHER");
  expect(filter.getLabel()).toBe("DITHER");
});

test("the snapshot button owns the original operation's pending work and failure", async () => {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "cam-snapshot-retirement" } });
  host.environment.mount(window);
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  const receivers: unknown[] = [];
  const options: CamViewOpts = {
    filterIndex: () => 0,
    noBackground: () => false,
    onFilterSelect() {},
    onNoBackgroundToggle() {},
    onDetail() {},
    onStart() {},
    onSnapshot() {
      receivers.push(this);
      return pending;
    },
  };
  buildCamView(window, options);
  const button = requiredFixtureValue(
    window.command("cam.snapshot"),
    "Cam declares its snapshot command",
  ).toolButton();
  window.child(button);
  window.flush();
  try {
    host.renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 0,
      clientY: 0,
      clickCount: 1,
      pointerType: "mouse",
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(receivers).toHaveLength(1);
    expect(receivers[0]).toBe(options);
    let finished = false;
    const retirement = host.environment.retirement.settled().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    window.dispose();
    const error = new Error("snapshot failed");
    fail(error);
    expect(await retirement).toBe(error);
  } finally {
    window.dispose();
    host.environment.dispose();
  }
});

test("a link's window offers the camera, and opens it only when it is turned on", async () => {
  let opened = 0;
  const release = bindCameraHost({
    open: () => {
      opened++;
      return Promise.resolve({
        frame: () => Promise.resolve(null),
        segmentation: null,
        close() {},
      });
    },
  });
  const offers: boolean[] = [];
  const driver = createCamDriver(build([]).output, {
    onStatus() {},
    onFilterLabel() {},
    onOverlay() {},
    onOffer: (on) => void offers.push(on),
  });
  try {
    driver.offer();
    expect([offers, opened]).toEqual([[true], 0]);
    await driver.start();
    expect([offers, opened]).toEqual([[true, false], 1]);
    // One that is on stays on.
    driver.offer();
    expect(offers).toEqual([true, false]);
    driver.stop();
    driver.offer();
    expect([offers, opened]).toEqual([[true, false, true], 1]);
  } finally {
    driver.teardown();
    release();
  }
});
