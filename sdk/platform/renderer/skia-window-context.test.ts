import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaPointerSample } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

function fixture(titled = false, document = false) {
  const surface = requireFixture(
    kit.MakeSurface(titled ? 240 : 80, titled ? 160 : 80),
    "skia-window-context.test.ts:22: expected kit.MakeSurface(titled ? 240 : 80, titled ? 160 : 80)",
  );
  const text = new SkiaText(kit, titled ? { ui: uiFont, mono: uiFont } : {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: titled
      ? {
          name: "context",
          noResize: true,
          width: 240,
          height: 160,
          ...(document ? { document: true, documentIcon: "px-file-text" } : {}),
        }
      : { name: "context", noTitlebar: true, noResize: true, width: 80, height: 80 },
  });
  const child = new Box().w(40).h(40);
  root.child(child);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: titled ? 240 : 80,
        viewportHeight: titled ? 160 : 80,
        containingWidth: titled ? 240 : 80,
        containingHeight: titled ? 160 : 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  root.reveal(false);
  root.setActive(true);
  const tree = renderer.tree(root.frameId());
  let serial = 0;
  const pointer = (extra: Partial<SkiaPointerSample> = {}) =>
    renderer.pointer(tree, {
      type: "down",
      pointerId: ++serial,
      x: 10,
      y: 10,
      button: 2,
      buttons: 2,
      pointerType: "mouse",
      primary: true,
      ...extra,
    });
  return {
    root,
    child,
    tree,
    renderer,
    pointer,
    mounted,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Window context menu receives secondary coordinates and owns native-default disposition", () => {
  const f = fixture();
  const samples: number[][] = [];
  try {
    const off = windowSystem(f.root).onFrameContextMenu((sample) => {
      samples.push([sample.x, sample.y]);
      sample.preventDefault();
    });
    expect(f.pointer().nativeDefault).toBe("suppress");
    expect(samples).toEqual([[10, 10]]);
    off();
    off();
    f.pointer();
    expect(samples).toHaveLength(1);
    expect(f.tree.contextMenuListeners.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("primary, middle, plain touch and detached window input do not deliver frame context menus", () => {
  const f = fixture();
  let calls = 0;
  try {
    windowSystem(f.root).onFrameContextMenu(() => calls++);
    f.pointer({ button: 0, buttons: 1 });
    f.pointer({ button: 1, buttons: 4 });
    // A finger touching down is a primary press: no menu.
    f.pointer({ pointerType: "touch", button: 0, buttons: 1 });
    expect(calls).toBe(0);
    // A touch host's secondary press (a long press, touch-gestures.ts) is one.
    f.pointer({ pointerType: "touch" });
    expect(calls).toBe(1);
    f.pointer({ pointerType: "pen" });
    expect(calls).toBe(2);
    f.mounted.dispose();
    expect(f.tree.contextMenuListeners.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("frame registration removed or added during semantic context press observes exact delivery snapshot", () => {
  const f = fixture();
  const calls: string[] = [];
  try {
    let off = windowSystem(f.root).onFrameContextMenu(() => calls.push("old"));
    let replace = true;
    f.child.onRightClick(() => {
      if (!replace) return;
      replace = false;
      off();
      off = windowSystem(f.root).onFrameContextMenu(() => calls.push("new"));
    });
    f.root.flush();
    f.pointer();
    expect(calls).toEqual([]);
    f.root.flush();
    f.pointer();
    expect(calls).toEqual(["new"]);
  } finally {
    f.dispose();
  }
});

test("sibling frame listeners honor disposal and exclude reentrant registration until next gesture", () => {
  const f = fixture();
  const calls: string[] = [];
  try {
    let offNext = () => {};
    const offFirst = windowSystem(f.root).onFrameContextMenu(() => {
      calls.push("first");
      offNext();
      windowSystem(f.root).onFrameContextMenu(() => calls.push("replacement"));
    });
    offNext = windowSystem(f.root).onFrameContextMenu(() => calls.push("retired"));
    f.pointer();
    expect(calls).toEqual(["first"]);
    offFirst();
    f.pointer();
    expect(calls).toEqual(["first", "replacement"]);
  } finally {
    f.dispose();
  }
});

test("reentrant pointer move cancels remaining frame listeners and stale preventDefault", () => {
  const f = fixture();
  const calls: string[] = [];
  try {
    windowSystem(f.root).onFrameContextMenu((sample) => {
      calls.push("first");
      f.renderer.pointer(f.tree, {
        type: "move",
        pointerId: 1,
        x: 12,
        y: 12,
        button: -1,
        buttons: 2,
        pointerType: "mouse",
        primary: true,
      });
      sample.preventDefault();
    });
    windowSystem(f.root).onFrameContextMenu(() => calls.push("stale"));
    const result = f.pointer();
    expect(calls).toEqual(["first"]);
    expect(result.nativeDefault).toBe("allow");
    expect(f.tree.pointerPresentation?.x).toBe(12);
  } finally {
    f.dispose();
  }
});

test("disposing the window inside its context menu cancels remaining exact-owner callbacks", () => {
  const f = fixture();
  const calls: string[] = [];
  try {
    windowSystem(f.root).onFrameContextMenu(() => {
      calls.push("first");
      f.root.dispose();
    });
    windowSystem(f.root).onFrameContextMenu(() => calls.push("stale"));
    f.pointer();
    expect(calls).toEqual(["first"]);
    f.mounted.dispose();
    expect(f.tree.stopped).toBe(true);
    expect(f.tree.contextMenuListeners.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("throwing frame listener cannot cancel a replacement pointer acquired by its callback", () => {
  const f = fixture();
  let replacement = false;
  try {
    windowSystem(f.root).onFrameContextMenu(() => {
      if (replacement) return;
      replacement = true;
      f.renderer.cancelHostInput(f.tree, { type: "pointer", pointerId: 1 });
      f.pointer({ pointerId: 1, x: 14, y: 14 });
      throw new Error("context callback failed");
    });
    expect(() => f.pointer()).toThrow("context callback failed");
    expect(f.tree.pointerLifetimes.has(1)).toBe(true);
    expect(f.tree.pointerPresentation?.x).toBe(14);
  } finally {
    f.dispose();
  }
});

test("unmount and remount of the same frame id cannot deliver stale frame callbacks", () => {
  const f = fixture();
  const calls: string[] = [];
  let next: typeof f.tree | undefined;
  try {
    const snapshot = windowFrameNode(f.root).snapshot();
    windowSystem(f.root).onFrameContextMenu(() => {
      calls.push("old");
      f.mounted.dispose();
      next = f.renderer.mount(snapshot, f.tree.target, () => ({ type: "ignored" }), {
        ...f.tree.inputs,
        userInteractionEligible: () => true,
      });
      f.renderer.command(next, {
        type: "window-frame",
        id: snapshot.id,
        command: { type: "on-context-menu", handler: () => calls.push("new") },
      });
    });
    windowSystem(f.root).onFrameContextMenu(() => calls.push("stale"));
    f.pointer();
    expect(calls).toEqual(["old"]);
    expect(f.renderer.tree(snapshot.id)).toBe(next);
    f.renderer.pointer(requireFixture(next, "skia-window-context.test.ts:260: expected next"), {
      type: "down",
      pointerId: 9,
      x: 10,
      y: 10,
      button: 2,
      buttons: 2,
      pointerType: "mouse",
      primary: true,
    });
    expect(calls).toEqual(["old", "new"]);
  } finally {
    if (next) f.renderer.unmount(next);
    f.dispose();
  }
});

test("context shield suppresses secondary defaults while delivering the pointer", () => {
  const f = fixture();
  const calls: string[] = [];
  try {
    f.child.onPointer((sample) => {
      if (sample.phase === "down") calls.push("down");
    });
    f.child.onRightClick(() => calls.push("context"));
    windowSystem(f.root).onFrameContextMenu(() => calls.push("frame-context"));
    f.root.flush();
    f.pointer({ suppressContextMenu: true });
    expect(calls).toEqual(["down"]);
  } finally {
    f.dispose();
  }
});

test("a titlebar right-click no frame handler took reports the frame menu", () => {
  const f = fixture(true);
  const menus: number[][] = [];
  const intents: string[] = [];
  try {
    const frame = windowFrameNode(f.root);
    const titlebar = requireFixture(
      frame.childNodes.find((node) => node.kind === "window-titlebar"),
      'skia-window-context.test.ts:300: expected frame.childNodes.find((node) => node.kind === "window-titlebar")',
    );
    const bar = f.tree.rect(titlebar.id);
    const y = (bar.top + bar.bottom) / 2;
    const maximize = requireFixture(
      titlebar.childNodes.find((node) => node.kind === "window-maximize"),
      'skia-window-context.test.ts:303: expected titlebar.childNodes.find((node) => node.kind === "window-maximize")',
    );
    const max = f.tree.rect(maximize.id);
    windowSystem(f.root).onFrameEvent((event) => {
      if (event.type === "intent") intents.push(event.intent.type);
    });
    windowSystem(f.root).onFrameMenu(({ x, y }) => menus.push([x, y]));

    expect(f.pointer({ x: 60, y }).nativeDefault).toBe("suppress");
    expect(menus).toEqual([[60, y]]);
    // The title is the titlebar's too (a press on it opens the palette; a
    // right-click is the frame's menu).
    const title = requireFixture(
      titlebar.childNodes.find((node) => node.kind === "window-title"),
      'skia-window-context.test.ts:314: expected titlebar.childNodes.find((node) => node.kind === "window-title")',
    );
    const pill = f.tree.rect(title.id);
    const titleX = (pill.left + pill.right) / 2;
    f.pointer({ x: titleX, y: (pill.top + pill.bottom) / 2 });
    expect(menus).toEqual([
      [60, y],
      [titleX, (pill.top + pill.bottom) / 2],
    ]);
    menus.splice(1);
    // The body and the caption buttons are not the titlebar.
    f.pointer({ x: 60, y: bar.bottom + 30 });
    expect(menus).toHaveLength(1);
    f.pointer({ x: (max.left + max.right) / 2, y: (max.top + max.bottom) / 2 });
    expect(menus).toHaveLength(1);
    expect(intents).toEqual(["snap-menu"]);

    // A window's own handler answers first; preventDefault keeps the frame menu away.
    let take = true;
    f.root.onContextMenu((sample) => {
      if (take) sample.preventDefault();
    });
    f.pointer({ x: 60, y });
    expect(menus).toHaveLength(1);
    take = false;
    f.pointer({ x: 60, y });
    expect(menus).toHaveLength(2);
  } finally {
    f.dispose();
  }
});

test("a right-click on a document's title icon is reported as the icon's", () => {
  const f = fixture(true, true);
  const samples: { titlebar: boolean; titleIcon: boolean }[] = [];
  try {
    const frame = windowFrameNode(f.root);
    const titlebar = requireFixture(
      frame.childNodes.find((node) => node.kind === "window-titlebar"),
      'skia-window-context.test.ts:350: expected frame.childNodes.find((node) => node.kind === "window-titlebar")',
    );
    const title = requireFixture(
      titlebar.childNodes.find((node) => node.kind === "window-title"),
      'skia-window-context.test.ts:351: expected titlebar.childNodes.find((node) => node.kind === "window-title")',
    );
    const [icon, label] = title.childNodes;
    expect(icon.kind).toBe("icon");
    // Capture the raw samples the renderer reports.
    f.tree.contextMenuListeners.add({
      handler: (sample) => {
        samples.push({ titlebar: sample.titlebar, titleIcon: sample.titleIcon });
      },
    });
    const at = (id: typeof icon.id) => {
      const rect = f.tree.rect(id);
      return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
    };
    f.pointer(at(icon.id));
    f.pointer(at(label.id));
    expect(samples).toEqual([
      { titlebar: true, titleIcon: true },
      { titlebar: true, titleIcon: false },
    ]);
  } finally {
    f.dispose();
  }
});

test("a hovered title arrow stays in the Skia hit path through its palette action", () => {
  const f = fixture(true);
  try {
    const frame = windowFrameNode(f.root);
    const titlebar = requireFixture(
      frame.childNodes.find((node) => node.kind === "window-titlebar"),
      'skia-window-context.test.ts:379: expected frame.childNodes.find((node) => node.kind === "window-titlebar")',
    );
    const title = requireFixture(
      titlebar.childNodes.find((node) => node.kind === "window-title"),
      'skia-window-context.test.ts:380: expected titlebar.childNodes.find((node) => node.kind === "window-title")',
    );
    const arrow = requireFixture(
      title.childNodes.at(-1),
      "skia-window-context.test.ts:381: expected title.childNodes.at(-1)",
    );
    const center = (rect: ReturnType<typeof f.tree.rect>) => ({
      x: (rect.left + rect.right) / 2,
      y: (rect.top + rect.bottom) / 2,
    });
    const send = (type: SkiaPointerSample["type"], point: { x: number; y: number }) =>
      f.renderer.pointer(f.tree, {
        type,
        ...point,
        pointerId: 1,
        button: 0,
        buttons: type === "down" ? 1 : 0,
        pointerType: "mouse",
        primary: true,
      });
    send("move", center(f.tree.rect(title.id)));
    expect(arrow.state.layout.hidden).toBe(false);
    const arrowPoint = center(f.tree.rect(arrow.id));
    send("move", arrowPoint);
    expect(arrow.state.layout.hidden).toBe(false);
    send("down", arrowPoint);
    // This direct renderer fixture has no UI environment for the overlay.
    // Reaching that requirement proves the arrow press reached Window.#openPalette.
    expect(() => send("up", arrowPoint)).toThrow("widget has no owning UI environment");
  } finally {
    f.dispose();
  }
});
