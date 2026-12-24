import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { desktopPictureProp } from "../../sdk/system/appearance/internal/desktop-picture.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { Input } from "../../sdk/gui/toolkit.ts";
import type { DesktopIconModel } from "../../sdk/platform/renderer/desktop-icon-contract.ts";
import { desktopIconSurface } from "./surface.ts";

const area = { left: 0, top: 0, right: 800, bottom: 500, width: 800, height: 500 };
const bounds = { left: 672, top: 40, right: 760, bottom: 95, width: 88, height: 55 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
function fixture(overrides: Partial<DesktopIconModel> = {}) {
  const host = recordingEnvironment(800);
  const calls: unknown[] = [];
  const surface = desktopIconSurface(
    host.environment,
    {
      workingArea: () => area,
      clampPosition: (p) => p,
      onDesktopDrop: (paths, point) => {
        calls.push(["import", paths, point]);
      },
    },
    () => "/Home/Desktop",
  );
  const model: DesktopIconModel = {
    id: "computer",
    name: "Computer",
    glyph: "px-computer",
    isAlias: false,
    isBuiltin: true,
    position: { x: 40, y: 40 },
    onOpen: () => calls.push("open"),
    onContextMenu: (point) => calls.push(["context", point]),
    onReposition: (point) => calls.push(["position", point]),
    ...overrides,
  };
  surface.render([model]);
  surface.root.flush();
  const tile = requiredFixtureValue(
    surface.root.childNodes.find((node) => node.state.paint.recipe === "desktop-icon"),
    'shell/desktop/surface.test.ts requires surface.root.childNodes.find((node) => node.state.paint.recipe === "desktop-icon")',
  );
  return { ...host, surface, tile, calls, model };
}

test("shared desktop single selection does not consume its double-click open handler", () => {
  const f = fixture();
  const press = {
    type: "press",
    id: f.tile.id,
    button: 0,
    clientX: 700,
    clientY: 60,
    clickCount: 1,
    pointerType: "mouse",
    bounds,
    modifiers,
  } as const;
  f.renderer.emit(press);
  expect(f.surface.selectedId()).toBe("computer");
  expect(f.calls).toEqual([]);
  f.renderer.emit({ ...press, clickCount: 2 });
  expect(f.calls).toEqual(["open"]);
  f.renderer.commandResults.push({ type: "rect", rect: bounds });
  f.renderer.emit({
    type: "context-press",
    id: f.tile.id,
    clientX: 710,
    clientY: 70,
    bounds,
    modifiers,
  });
  expect(f.calls.at(-1)).toEqual(["context", { x: 710, y: 70 }]);
  f.surface.dispose();
  f.environment.dispose();
});

test("an icon given another name is still the selected one", () => {
  const f = fixture({ id: "/a", name: "a" });
  const other = { ...f.model, id: "/b", name: "b" };
  f.surface.render([f.model, other]);
  f.surface.root.flush();
  const tile = f.surface.root.childNodes.find(
    (node) => widgetKernel(node).state.paint.recipe === "desktop-icon",
  );
  if (!tile) throw new Error("no icon is drawn");
  f.renderer.emit({
    type: "press",
    id: tile.id,
    button: 0,
    clientX: 700,
    clientY: 60,
    clickCount: 1,
    pointerType: "mouse",
    bounds,
    modifiers,
  });
  f.renderer.commandResults.push({ type: "rect", rect: bounds }, { type: "rect", rect: bounds });
  const named: string[] = [];
  f.surface.beginRename(
    "/a",
    (name) => void named.push(name),
    false,
    (name) => `/${name}`,
  );
  const field = tile.childNodes.find((child) => child instanceof Input);
  if (!field) throw new Error("no name is edited");
  field.editValue("c", 1, 1);
  f.renderer.emit({
    type: "key",
    id: field.id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers,
  });
  expect(named).toEqual(["c"]);
  // What came before the new name was listed changes nothing.
  f.surface.render([f.model, other]);
  expect(f.surface.selectedId()).toBe("/a");
  f.surface.render([other, { ...f.model, id: "/c", name: "c" }]);
  expect(f.surface.selectedId()).toBe("/c");
  f.surface.dispose();
  f.environment.dispose();
});

test("a touch double-tap on a desktop icon opens it once", () => {
  // A tap opens under touch, and the second tap of a double-tap continues
  // the same click sequence (clickCount 2): it must not open again.
  const f = fixture();
  const tap = {
    type: "press",
    id: f.tile.id,
    button: 0,
    clientX: 700,
    clientY: 60,
    clickCount: 1,
    pointerType: "touch",
    bounds,
    modifiers,
  } as const;
  f.renderer.emit(tap);
  expect(f.calls).toEqual(["open"]);
  f.renderer.emit({ ...tap, clickCount: 2 });
  expect(f.calls).toEqual(["open"]);
  f.renderer.emit({ ...tap, clickCount: 1 });
  expect(f.calls).toEqual(["open", "open"]);
  f.surface.dispose();
  f.environment.dispose();
});

test("desktop icon, label and selection follow the wallpaper contrast together", () => {
  const previousPicture = desktopPictureProp.get();
  desktopPictureProp.set(null);
  const f = fixture();
  try {
    const [glyph, label] = f.tile.childNodes;
    expect(glyph.state.content.glyph?.inheritForeground).toBe(true);
    expect(f.tile.state.paint.foreground).toEqual({ token: "foreground", opacity: 0.85 });
    desktopPictureProp.set({ path: "/System/Pictures/Neptune.webp", fit: "fill" });
    expect(f.tile.state.paint.foreground).toEqual({ rgb: [245, 248, 255], opacity: 1 });
    expect(glyph.state.content.glyph?.shadow).toEqual({ rgb: [16, 39, 75], opacity: 1 });
    expect(label.state.paint.typography?.textShadow?.color).toEqual(
      glyph.state.content.glyph?.shadow,
    );
    f.renderer.emit({
      type: "press",
      id: f.tile.id,
      button: 0,
      clientX: 700,
      clientY: 60,
      clickCount: 1,
      pointerType: "mouse",
      bounds,
      modifiers,
    });
    expect(f.tile.state.paint.outline).toMatchObject({
      color: { rgb: [245, 248, 255], opacity: 0.9 },
      pattern: "dashed",
    });
    desktopPictureProp.set(null);
    expect(f.tile.state.paint.foreground).toEqual({ token: "foreground", opacity: 0.85 });
    expect(f.tile.state.paint.outline).toMatchObject({
      color: { token: "accent", opacity: 0.7 },
    });
  } finally {
    f.surface.dispose();
    f.environment.dispose();
    desktopPictureProp.set(previousPicture);
  }
});

test("shared desktop commits furniture placement only after an actual accepted drop", () => {
  const f = fixture();
  const begin = () => {
    f.renderer.commandResults.push({ type: "rect", rect: bounds });
    return f.renderer.emit({ type: "file-drag-start", id: f.tile.id });
  };
  expect(begin()).toMatchObject({ type: "file-drag-start", paths: [], itemId: "computer" });
  f.renderer.emit({ type: "file-drag-end", id: f.tile.id });
  expect(f.calls).toEqual([]);
  begin();
  f.renderer.emit({
    type: "file-drop-over",
    id: f.surface.root.id,
    paths: [],
    itemId: "computer",
    point: { x: 600, y: 120 },
    external: false,
  });
  const slot = f.surface.root.childNodes[0].childNodes[0];
  expect(slot.lifecycle).not.toBe("disposed");
  f.renderer.emit({ type: "file-drop-leave", id: f.surface.root.id });
  expect(slot.lifecycle).toBe("disposed");
  f.renderer.emit({
    type: "file-drop",
    id: f.surface.root.id,
    point: { x: 600, y: 120 },
    drop: { type: "internal", paths: [], itemId: "computer" },
  });
  f.renderer.emit({ type: "file-drag-end", id: f.tile.id });
  expect(f.calls).toEqual([["position", { x: 112, y: 120 }]]);
  f.surface.dispose();
  f.environment.dispose();
});

test("shared desktop imports real non-desktop paths and invalidates pending placement on disposal", () => {
  const f = fixture();
  f.renderer.emit({
    type: "file-drop",
    id: f.surface.root.id,
    point: { x: 100, y: 200 },
    drop: { type: "internal", paths: ["/Home/Documents/Notes"] },
  });
  expect(f.calls).toEqual([["import", ["/Home/Documents/Notes"], { x: 100, y: 200 }]]);
  f.renderer.commandResults.push({ type: "rect", rect: bounds });
  f.renderer.emit({ type: "file-drag-start", id: f.tile.id });
  f.renderer.emit({
    type: "file-drop",
    id: f.surface.root.id,
    point: { x: 600, y: 120 },
    drop: { type: "internal", paths: [], itemId: "computer" },
  });
  f.surface.dispose();
  f.renderer.emit({ type: "file-drag-end", id: f.tile.id });
  expect(f.calls).toHaveLength(1);
  expect(f.environment.mountedRoots).toBe(0);
  f.environment.dispose();
});

test("desktop icon actions retain exact native completions and original receivers", async () => {
  let reject!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, fail) => {
    reject = fail;
  });
  const receivers: unknown[] = [];
  const f = fixture({
    onOpen() {
      receivers.push(this);
      return pending;
    },
    onContextMenu() {
      receivers.push(this);
      return pending;
    },
    onReposition() {
      receivers.push(this);
      return pending;
    },
  });
  const owned: unknown[] = [];
  const originalOwn = f.environment.retirement.own.bind(f.environment.retirement);
  f.environment.retirement.own = (completion) => {
    owned.push(completion);
    originalOwn(completion);
  };
  try {
    f.renderer.emit({
      type: "press",
      id: f.tile.id,
      button: 0,
      clientX: 700,
      clientY: 60,
      clickCount: 1,
      pointerType: "mouse",
      bounds,
      modifiers,
    });
    expect(f.surface.openSelected()).toBe(true);
    f.renderer.emit({
      type: "press",
      id: f.tile.id,
      button: 0,
      clientX: 700,
      clientY: 60,
      clickCount: 2,
      pointerType: "mouse",
      bounds,
      modifiers,
    });
    f.renderer.commandResults.push({ type: "rect", rect: bounds });
    f.renderer.emit({
      type: "context-press",
      id: f.tile.id,
      clientX: 710,
      clientY: 70,
      bounds,
      modifiers,
    });
    f.renderer.emit({
      type: "press",
      id: f.tile.id,
      button: 0,
      clientX: 700,
      clientY: 60,
      clickCount: 1,
      pointerType: "touch",
      bounds,
      modifiers,
    });
    f.renderer.commandResults.push({ type: "rect", rect: bounds });
    f.renderer.emit({ type: "file-drag-start", id: f.tile.id });
    f.renderer.emit({
      type: "file-drop",
      id: f.surface.root.id,
      point: { x: 600, y: 120 },
      drop: { type: "internal", paths: [], itemId: "computer" },
    });
    f.renderer.emit({ type: "file-drag-end", id: f.tile.id });
    expect(owned).toHaveLength(5);
    expect(owned.every((completion) => completion === pending)).toBe(true);
    expect(receivers).toHaveLength(5);
    expect(receivers.every((receiver) => receiver === f.model)).toBe(true);
    f.surface.dispose();
    const failure = new Error("desktop action failed");
    reject(failure);
    expect(await f.environment.retirement.settled().catch((error: unknown) => error)).toBe(failure);
  } finally {
    f.surface.dispose();
    f.environment.dispose();
  }
});
