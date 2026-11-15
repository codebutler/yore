import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { installDesktopEnvironment } from "../environment/internal/ui-environment.ts";
import { PathField } from "./path-field.ts";

function find(root: WidgetNode, label: string): WidgetNode | null {
  if (root.state.semantics.label === label) return root;
  for (const child of root.childNodes) {
    const found = find(child, label);
    if (found) return found;
  }
  return null;
}

test("path completions remain a floating root and close with the path field", async () => {
  const host = recordingEnvironment();
  const releaseDesktop = installDesktopEnvironment(host.environment);
  try {
    const command = host.renderer.command.bind(host.renderer);
    host.renderer.command = (tree, request) =>
      request.type === "measure"
        ? {
            type: "rect",
            rect: { left: 20, top: 30, right: 220, bottom: 50, width: 200, height: 20 },
          }
        : command(tree, request);
    const mountedRoots: WidgetNode[] = [];
    const mount = host.environment.mount.bind(host.environment);
    host.environment.mount = (root, options) => {
      mountedRoots.push(root);
      return mount(root, options);
    };
    const pathField = new PathField({
      path: "/",
      folders: {
        isFolder: (path) => fixturePromise(() => path === "/Home"),
        list: () => fixturePromise(() => [{ path: "/Home", label: "Home" }]),
      },
      onNavigate: () => {},
    });
    host.environment.mount(pathField);
    const toggle = find(pathField, "Type a path");
    expect(toggle).not.toBeNull();
    host.renderer.emit({
      type: "press",
      id: requireFixture(toggle, "path-bar.test.ts:47: expected toggle").id,
      button: 0,
      clientX: 0,
      clientY: 0,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    const field = find(pathField, "Path");
    expect(field).not.toBeNull();
    host.renderer.emit({
      type: "input",
      id: requireFixture(field, "path-bar.test.ts:57: expected field").id,
      value: "/Ho",
    });
    // The folder list and the completion it feeds are both asynchronous.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(host.environment.mountedRoots).toBe(2);
    expect(host.renderer.mounts.at(-1)?.root.kind).toBe("popover");
    expect(mountedRoots[1]?.parent).toBeNull();
    expect(pathField.childNodes.some((child) => child.kind === "popover")).toBe(false);

    pathField.dispose();
    expect(mountedRoots[1]?.lifecycle).toBe("disposed");
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    releaseDesktop();
    host.environment.dispose();
  }
});
