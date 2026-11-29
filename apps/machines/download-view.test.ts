import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildDownloadView } from "./download-view.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => {
    mounted.unmount();
  });
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"]): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 80, bottom: 26, width: 80, height: 26 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

test("Machines download retains prompt, progress, error, controls, and disposal", () => {
  const renderer = new RecordingRenderer();
  let cancelled = 0;
  let downloads = 0;
  const mb = 1024 * 1024;
  const view = buildDownloadView(recordingWindow(renderer), {
    imageName: "Proof Disk",
    size: 100 * mb,
    resumeBytes: 25 * mb,
    onCancel: () => cancelled++,
    onDownload: () => downloads++,
  });
  expect(renderer.mounts).toHaveLength(1);

  let nodes = descendants(view.handle.root);
  const resume = nodes.find((node) => node.state.content.text?.startsWith("Resuming —"));
  const progress = nodes.find((node) => node.kind === "progress");
  const cancel = nodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Cancel",
  );
  const download = nodes.find(
    (node) => node.kind === "button" && node.state.content.text === "Download",
  );
  expect(resume?.state.layout.hidden).toBe(false);
  expect(progress?.state.control.progress).toBeNull();
  expect(download?.state.control.enabled).toBe(true);
  renderer.emit(
    press(
      requiredFixtureValue(
        download,
        "Machines download retains prompt, progress, error, controls, and disposal requires download",
      ).id,
    ),
  );
  renderer.emit(
    press(
      requiredFixtureValue(
        cancel,
        "Machines download retains prompt, progress, error, controls, and disposal requires cancel",
      ).id,
    ),
  );
  expect(downloads).toBe(1);
  expect(cancelled).toBe(1);

  view.handle.setPhase("downloading");
  expect(resume?.state.layout.hidden).toBe(true);
  expect(download?.state.control.enabled).toBe(false);
  view.handle.setProgress({ loaded: 50 * mb, total: 100 * mb, partsDone: 2, partsTotal: 4 });
  expect(progress?.state.control.progress).toBe(50);
  nodes = descendants(view.handle.root);
  expect(nodes.some((node) => node.state.content.text === "50%")).toBe(true);
  expect(nodes.some((node) => node.state.content.text === "50 MB of 100 MB · part 2 of 4")).toBe(
    true,
  );

  view.handle.setError("Network proof failed");
  const error = descendants(view.handle.root).find(
    (node) => node.state.content.text === "Network proof failed",
  );
  expect(error?.state.layout.hidden).toBe(false);
  expect(download?.state.control.enabled).toBe(true);

  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
