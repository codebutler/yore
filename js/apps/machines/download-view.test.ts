import { expect, test } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type RetainedNode } from "../../../sdk/gui/retained.ts";
import type { RetainedEvent } from "../../../sdk/platform/renderer/types.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildDownloadView } from "./download-view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "machines-download-window");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible: signal(true),
  };
}

function descendants(root: RetainedNode): RetainedNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: RetainedNode["id"]): RetainedEvent {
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
  const view = buildDownloadView(retainedChrome(renderer), {
    imageName: "Proof Disk",
    size: 100 * mb,
    resumeBytes: 25 * mb,
    onCancel: () => cancelled++,
    onDownload: () => downloads++,
  });
  expect(renderer.mounts).toHaveLength(1);

  let nodes = descendants(view.root);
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
  renderer.emit(press(download!.id));
  renderer.emit(press(cancel!.id));
  expect(downloads).toBe(1);
  expect(cancelled).toBe(1);

  view.setPhase("downloading");
  expect(resume?.state.layout.hidden).toBe(true);
  expect(download?.state.control.enabled).toBe(false);
  view.setProgress({ loaded: 50 * mb, total: 100 * mb, partsDone: 2, partsTotal: 4 });
  expect(progress?.state.control.progress).toBe(50);
  nodes = descendants(view.root);
  expect(nodes.some((node) => node.state.content.text === "50%")).toBe(true);
  expect(nodes.some((node) => node.state.content.text === "50 MB of 100 MB · part 2 of 4")).toBe(
    true,
  );

  view.setError("Network proof failed");
  const error = descendants(view.root).find(
    (node) => node.state.content.text === "Network proof failed",
  );
  expect(error?.state.layout.hidden).toBe(false);
  expect(download?.state.control.enabled).toBe(true);

  view.dispose();
  view.dispose();
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});
