import { expect, test } from "bun:test";
import {
  RecordingRenderer,
  WidgetNode,
  type RecordingTree,
  type WidgetMountOptions,
} from "../widget-kernel.ts";
import { recordingEnvironment } from "../test-environment.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { windowFrameNode } from "./window-frame/frame-node.ts";
import { Window } from "./widgets/window.ts";
import { createSemanticGroupScope, semanticGroupNamespace } from "./semantic-group-scope.ts";
import {
  RENDERER_SNAPSHOT_ADMISSION,
  type RendererSnapshotAdmission,
} from "../../platform/renderer/renderer-admission.ts";
import type { RenderSnapshot } from "../../platform/renderer/types.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";

type Entry = "kernel" | "as-root";
type Target = { name: string };
function makeRoot(kind: "node" | "window"): WidgetNode {
  if (kind === "window") return new Window({ frame: { name: "selected-root" } });
  return new WidgetNode("box");
}
function mount<TTarget>(
  entry: Entry,
  node: WidgetNode,
  renderer: RecordingRenderer<TTarget>,
  target: TTarget,
  environment?: UiEnvironment,
  options?: WidgetMountOptions,
) {
  return entry === "kernel"
    ? widgetKernel(node).mount(renderer, target, environment, options)
    : node._mountAsRoot(renderer, target, environment, options);
}
class AdmittingRenderer extends RecordingRenderer<Target> {
  readonly admissions: { target: Target; root: RenderSnapshot }[] = [];
  readonly failure = new Error("initial mount refused");
  reject = true;
  [RENDERER_SNAPSHOT_ADMISSION](
    request: RendererSnapshotAdmission<Target, RecordingTree<Target>>,
  ): void {
    if (request.type !== "initial-snapshot") return;
    this.admissions.push({ target: request.target, root: request.root });
    if (this.reject) throw this.failure;
  }
}
class StartingRenderer extends RecordingRenderer<Target> {
  readonly failure = new Error("renderer start failed");
  reject = true;
  override mount(...args: Parameters<RecordingRenderer<Target>["mount"]>): RecordingTree<Target> {
    if (this.reject) throw this.failure;
    return super.mount(...args);
  }
}
for (const entry of ["kernel", "as-root"] as const) {
  for (const kind of ["node", "window"] as const)
    test(`${entry} mounts the ${kind} renderer root with its target and environment`, () => {
      const host = recordingEnvironment(),
        nextHost = recordingEnvironment();
      const node = makeRoot(kind);
      const selected = node instanceof Window ? windowFrameNode(node) : node;
      const child = new WidgetNode("text");
      node.append(child);
      const renderer = new RecordingRenderer<Target>(),
        target = { name: "first" },
        scope = createSemanticGroupScope();
      const mounted = mount(entry, node, renderer, target, host.environment, {
        semanticGroupScope: scope,
      });
      try {
        expect(renderer.mounts).toHaveLength(1);
        expect(renderer.mounts[0]?.target).toBe(target);
        expect(renderer.mounts[0]?.root.id).toBe(selected.id);
        expect(renderer.mounts[0]?.inputs.groupNamespace).toBe(semanticGroupNamespace(scope));
        expect(node.lifecycle).toBe("mounted");
        expect(selected.lifecycle).toBe("mounted");
        expect(child.lifecycle).toBe("mounted");
        expect(node.environment).toBe(host.environment);
        expect(selected.environment).toBe(host.environment);
        expect(child.environment).toBe(host.environment);
        expect(() => mount(entry, node, renderer, target, host.environment)).toThrow(
          "already attached",
        );
        mounted.unmount();
        expect(node.lifecycle).toBe("detached");
        expect(selected.lifecycle).toBe("detached");
        expect(child.environment).toBeNull();
        const secondRenderer = new RecordingRenderer<number>();
        const second = mount(entry, node, secondRenderer, 42, nextHost.environment);
        expect(secondRenderer.mounts[0]?.target).toBe(42);
        expect(secondRenderer.mounts[0]?.root.id).toBe(selected.id);
        expect(child.environment).toBe(nextHost.environment);
        second.dispose();
        expect(node.lifecycle).toBe("disposed");
        expect(selected.lifecycle).toBe("disposed");
        expect(child.lifecycle).toBe("disposed");
        expect(() => mount(entry, node, renderer, target)).toThrow("is disposed");
      } finally {
        mounted.dispose();
        host.environment.dispose();
        nextHost.environment.dispose();
      }
    });
  test(`${entry} admits the Window frame before hooks and preserves a refused mount for retry`, () => {
    const host = recordingEnvironment(),
      renderer = new AdmittingRenderer(),
      target = { name: "retry" };
    const win = new Window({ frame: { name: "retry-window" } }),
      child = new WidgetNode("text");
    win.append(child);
    const node: WidgetNode = win,
      frame = windowFrameNode(win);
    let hooks = 0;
    widgetKernel(child).whenHostServices((services) => {
      expect(services).toBe(host.environment.hostServices);
      hooks++;
      widgetKernel(child).semantics({ label: "restored-on-selected-root" });
    });
    let caught: unknown;
    try {
      mount(entry, node, renderer, target, host.environment);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(renderer.failure);
    expect(hooks).toBe(0);
    expect(renderer.mounts).toHaveLength(0);
    expect(win.lifecycle).toBe("detached");
    expect(frame.lifecycle).toBe("detached");
    expect(win.environment).toBeNull();
    renderer.reject = false;
    const mounted = mount(entry, node, renderer, target, host.environment);
    try {
      expect(hooks).toBe(1);
      expect(renderer.admissions).toHaveLength(3);
      expect(
        renderer.admissions.every(
          (request) => request.target === target && request.root.id === frame.id,
        ),
      ).toBe(true);
      expect(JSON.stringify(renderer.mounts[0]?.root)).toContain("restored-on-selected-root");
      expect(win.environment).toBe(host.environment);
      expect(frame.environment).toBe(host.environment);
    } finally {
      mounted.dispose();
      host.environment.dispose();
    }
  });
  test(`${entry} keeps a Window detached when renderer startup throws and can retry`, () => {
    const host = recordingEnvironment(),
      renderer = new StartingRenderer(),
      target = { name: "start" };
    const win = new Window({ frame: { name: "startup-window" } }),
      node: WidgetNode = win,
      frame = windowFrameNode(win);
    let caught: unknown;
    try {
      mount(entry, node, renderer, target, host.environment);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(renderer.failure);
    expect(win.lifecycle).toBe("detached");
    expect(frame.lifecycle).toBe("detached");
    expect(win.environment).toBeNull();
    renderer.reject = false;
    const mounted = mount(entry, node, renderer, target, host.environment);
    try {
      expect(renderer.mounts[0]?.root.id).toBe(frame.id);
      expect(win.lifecycle).toBe("mounted");
    } finally {
      mounted.dispose();
      host.environment.dispose();
    }
  });
  test(`${entry} preserves disposed-environment and parented-root checks`, () => {
    const host = recordingEnvironment();
    host.environment.dispose();
    const win = new Window({ frame: { name: "disposed-environment" } }),
      renderer = new RecordingRenderer<Target>(),
      target = { name: "rejected" };
    expect(() => mount(entry, win, renderer, target, host.environment)).toThrow(
      "UI environment is disposed",
    );
    expect(renderer.mounts).toHaveLength(0);
    expect(win.lifecycle).toBe("detached");
    win.dispose();
    const parent = new WidgetNode("box"),
      child = new WidgetNode("box");
    parent.append(child);
    expect(() => mount(entry, child, renderer, target)).toThrow("only an unparented widget");
    expect(renderer.mounts).toHaveLength(0);
    expect(child.parent).toBe(parent);
    parent.dispose();
  });
}
test("UiEnvironment owns and disposes a Window mounted through its semantic root", () => {
  const host = recordingEnvironment(),
    win = new Window({ frame: { name: "owned-window" } }),
    frame = windowFrameNode(win);
  const node: WidgetNode = win;
  const mounted = host.environment.mount(node);
  expect(host.environment.mountedRoots).toBe(1);
  expect(host.renderer.mounts[0]?.root.id).toBe(frame.id);
  expect(win.environment).toBe(host.environment);
  host.environment.dispose();
  expect(host.environment.mountedRoots).toBe(0);
  expect(win.lifecycle).toBe("disposed");
  expect(frame.lifecycle).toBe("disposed");
  mounted.dispose();
});
