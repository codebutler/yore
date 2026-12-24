import { expect, spyOn, test } from "bun:test";
import {
  desktopLayerRect,
  hostsEnabled,
  invalidateHostedDescendant,
  paintScreenHost,
  paintShadowsInCssOrder,
  setScreenHostSaverMode,
  windowEffectsCompositor,
} from "./compositor.ts";
import { HOSTED_WINDOW_FILTER } from "./window-host-filter.ts";

test("the first CSS shadow paints over the second", () => {
  const painted: string[] = [];
  paintShadowsInCssOrder(["gap", "outer edge"], (shadow) => painted.push(shadow));
  expect(painted).toEqual(["outer edge", "gap"]);
});

test("compositor capability is inert without the browser canvas extension", () => {
  expect(hostsEnabled()).toBe(false);
  expect(windowEffectsCompositor.hostsEnabled()).toBe(false);
  expect(windowEffectsCompositor.animationDuration(480)).toBe(480);
});

test("window host paint reblits descendant canvases so buffer alpha is kept", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("paintDescendantCanvases");
  expect(source).toContain("eachDescendantCanvas");
  expect(source).toContain("root.shadowRoot");
  expect(source).toContain("canvasOverflowClip");
  expect(source).toContain("clipHostedCanvasBlit");
  expect(source).toContain("overflowClientBlitRect");
  expect(source).toContain("host.clientLeft");
  expect(source).toContain("host.clientTop");
  expect(source).toContain("snapBlitRect(");
  expect(source).toContain("ctx.globalAlpha = b.alpha");
  expect(source).toContain(
    "ctx.drawImage(b.canvas, i.sx, i.sy, i.sw, i.sh, i.dx, i.dy, i.dw, i.dh)",
  );
  // object-fit places the bitmap inside its box, as the DOM would.
  expect(source).toContain("objectFitRect(dest, canvas.width, canvas.height, cs.objectFit, dpr)");
});

test("descendant canvases are hidden from the snapshot, not punched out of it", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const body = source.slice(
    source.indexOf("function paintDescendantCanvases("),
    source.indexOf("* How opaque this window WANTS to be"),
  );
  // Clearing every canvas box erased the DOM interleaved with it (#1017: a
  // Slide card with empty paint canvases rendered as an empty artboard). Only
  // a canvas hidden during THIS paint, still mis-drawn in the captured record,
  // is cleared, and only before any bitmap is drawn.
  expect(body).toContain("hideFromSnapshot(canvas)");
  expect(body).toContain("if (fresh.has(canvas)) ctx.clearRect(");
  // Only a canvas masked by this paint is cleared, not one already masked.
  expect(body).toContain("if (hideFromSnapshot(canvas)) fresh.add(canvas)");
  const clearAt = body.indexOf("ctx.clearRect(");
  const drawAt = body.indexOf("ctx.drawImage(");
  expect(drawAt).toBeGreaterThan(clearAt);
  expect(body.slice(drawAt)).not.toContain("ctx.clearRect(");
  // The mask also hides the canvas element's own CSS background (Amp's viz
  // tint), so it is painted back under the bitmap.
  const fillAt = body.indexOf("ctx.fillRect(b.box.dx, b.box.dy, b.box.dw, b.box.dh)");
  expect(fillAt).toBeGreaterThan(-1);
  expect(fillAt).toBeLessThan(drawAt);
  // The mask is released when a host goes away, so an unhosted canvas paints.
  const tearDown = source.slice(source.indexOf("function tearDownHost"));
  expect(tearDown.indexOf("releaseSnapshotHidden(host)")).toBeGreaterThan(-1);
  // A canvas that moved into another hosted window keeps that host's mask.
  const release = source.slice(source.indexOf("function releaseSnapshotHidden"));
  expect(release.slice(0, release.indexOf("\n}\n"))).toContain("releaseHiddenCanvas(host, canvas)");
  expect(body).toContain("const overflowHost = snapBlitRect(");
  expect(tearDown.indexOf("releaseSnapshotHidden(host)")).toBeLessThan(
    tearDown.indexOf("host.remove()"),
  );
});

test("hosted descendant invalidation is inert without the canvas extension", () => {
  expect(() => {
    invalidateHostedDescendant(null);
  }).not.toThrow();
});

test("saver mode can raise a missing screen host without throwing", () => {
  expect(() => {
    setScreenHostSaverMode(true);
  }).not.toThrow();
  expect(() => {
    setScreenHostSaverMode(false);
  }).not.toThrow();
});

test("hosted saver mode omits window chrome from the screen composite", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("setScreenHostSaverMode");
  expect(source).toContain("invalidateHostedDescendant");
  expect(source).toContain('document.body.classList.contains("saver-active")');
  expect(source).toContain("WIN_HOST_CLASS");
  expect(source).toContain('child.id === "content"');
  expect(source).toContain('child.id === "yore-taskbar"');
});

test("skipped hosts hide the canvas box and keep the window child visible", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain('win.style.visibility = "visible"');
  expect(source).toContain(
    'host.style.visibility === "hidden" && win.style.visibility !== "visible"',
  );
  expect(source).not.toContain("yore-win-capture-dock");
});

test("dissolve snapshots bake the composite drop shadow into the overlay", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("export function stampHostShadow");
  expect(source).toContain("export function expandRectForShadow");
  expect(source).toContain("fillOuterShadow");
  const effects = await Bun.file(new URL("./dom-window-effects.ts", import.meta.url)).text();
  expect(effects).toContain("shadow: true");
});

test("primeWindowHost paints a just-shown host instead of waiting on requestPaint", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("export function primeWindowHost");
  expect(source).toContain("host.onpaint?.()");
});

test("skipping a host syncs it back into layout before reveal snapshots it", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("syncWindowHostVisibility(host)");
  const skip = source.slice(source.indexOf("export function setWindowHostSkipped"));
  expect(skip.indexOf("syncWindowHostVisibility(host)")).toBeGreaterThan(-1);
  expect(skip.indexOf("syncWindowHostVisibility(host)")).toBeLessThan(skip.indexOf("if (hide)"));
});

test("wrapWindow has no skip mode — a wrap is a plain host, in the mount's task", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("export function wrapWindow(handle: WindowHandle): HostCanvas | null");
  expect(source).not.toContain("opts.skip");
  expect(source).toContain('if (win.closest(".yore-modal-host")) return null');
  const mount = await Bun.file(new URL("./desktop-window-root.ts", import.meta.url)).text();
  expect(mount).toContain('import { hostsEnabled, wrapWindow } from "./compositor.ts"');
  expect(mount).not.toContain('await import("../sdk/platform/compositor.ts")');
});

test("a hosted window's presence rides a property and an explicit raster filter", async () => {
  const frame = await Bun.file(new URL("./window-frame-renderer.ts", import.meta.url)).text();
  expect(frame).toContain('style.setProperty("--yore-presence-alpha", alpha)');
  expect(frame).toContain(
    "syncHostedWindowFilter(this.element, state.visible, !!this.options.dialog)",
  );
  expect(HOSTED_WINDOW_FILTER).toBe(
    "opacity(var(--yore-win-alpha, var(--yore-presence-alpha, 1)))",
  );
  const compositor = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(compositor).toContain('["--yore-win-alpha", "--yore-presence-alpha"]');
});

test("tearing down a host drops it from the transition paint pump", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const tearDown = source.slice(source.indexOf("function tearDownHost"));
  expect(tearDown.indexOf("_transitioningFrames.delete(host)")).toBeGreaterThan(-1);
  expect(tearDown.indexOf("_transitioningFrames.delete(host)")).toBeLessThan(
    tearDown.indexOf("host.remove()"),
  );
  const pump = source.slice(source.indexOf("function pumpTransitionPaints"));
  expect(source).toContain("function pruneTransitioningFrames");
  expect(source).toContain("if (!el.isConnected) _transitioningFrames.delete(el)");
  expect(pump.indexOf("pruneTransitioningFrames()")).toBeGreaterThan(-1);
  expect(pump.indexOf("pruneTransitioningFrames()")).toBeLessThan(
    pump.indexOf("_transitioningFrames.size === 0"),
  );
});

test("frame transitions pump height as well as left/top so collapse paints", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("function isFrameBoxTransition");
  expect(source).toContain('e.propertyName === "height"');
  expect(source).toContain("syncBackingStore(el, box.width, box.height)");
  const handle = await Bun.file(new URL("./window.ts", import.meta.url)).text();
  expect(handle).toContain("box.height > 0 ? box.height : parseFloat(host.style.height)");
});

test("desktop-host capture flushes window visibility before copying a cube face", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  expect(source).toContain("flushWindowHostVisibility");
  expect(source).toContain("async function captureDesktopHost");
  expect(source).toContain("await nextFrame()");
  expect(source).toContain("settleBar");
  expect(source).toContain("void host.offsetWidth");
  expect(source).toContain("adoptTaskbar");
  expect(source).toContain('getElementById("yore-taskbar")');
  expect(source).toContain("setHostedTaskbarDock");
  expect(source).toContain("yore-taskbar-host");
  expect(source).toContain("paintTaskbarIntoScreen");
  expect(source).toContain("taskbarStageZ");
  expect(source).toContain("authorPx");
  expect(source).toContain('el.style.transform = "none"');
  expect(source).toContain("HTMLCanvasElement");
  expect(source).toContain("ctx.drawImage(el, x * dpr, y * dpr)");
  expect(source).not.toContain("stampTaskbar");
  expect(source).not.toContain("pinTaskbar");
});

test("drawChild never rewrites an unchanged hit-test transform (no paint→mutation→paint loop)", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const body = source.slice(
    source.indexOf("function drawChild("),
    source.indexOf("function syncBackingStore("),
  );
  // Every inline-style write is compare-before-write: a hosted window's
  // matrix is always the identity, and an unconditional none → identity
  // toggle per paint fed the window's style MutationObserver, which asked
  // for another paint — every hosted window repainted every frame forever.
  expect(body).toContain("current !== IDENTITY_TRANSFORM");
  expect(body).toContain('if (el.style.transformOrigin !== "0px 0px")');
  expect(body).toContain("if (el.style.transform !== next) el.style.transform = next;");
  expect(body).not.toContain("el.style.transform = t.toString();");
  expect(source).toContain('const IDENTITY_TRANSFORM = "matrix(1, 0, 0, 1, 0, 0)";');
});

test("an interactive skip still moves its hit-test transform in the screen composite", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const body = source.slice(
    source.indexOf("function paintScreenHost("),
    source.indexOf("let _fadeRaf = 0;"),
  );
  // A wobbling window is skipped from the composite but must stay clickable
  // where it was dropped: drawChild (invisibly) is what moves the matrix.
  // Bailing out with a bare `continue` left it clickable only where the drag
  // started until the wobble settled.
  expect(body).toContain('if (host._cbSkipInteractive && host.style.display !== "none")');
  expect(body).toContain("ctx.globalAlpha = 0;\n            drawChild(ctx, host, x, y);");
  expect(body).not.toContain("if (host._cbSkipPaint) continue;");
});

test("presentation is inert without hosts: unhosted content is always presented", async () => {
  const { hostedDescendantPresentation, retainWindowLive, onWindowHostPainted } =
    await import("./compositor.ts");
  // The browser presents un-hosted content itself, so nothing is ever parked.
  expect(hostedDescendantPresentation(null)).toBe("desktop");
  // An unwrapped window has no host to retain; the release is a safe no-op.
  const unhosted = { parentElement: null } as unknown as HTMLElement;
  expect(() => {
    retainWindowLive(unhosted)();
  }).not.toThrow();
  expect(() => {
    onWindowHostPainted(unhosted, () => {})();
  }).not.toThrow();
});

test("damage and frame callbacks follow presentation, not window classes", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  // One predicate decides whether a host is worth painting.
  const paint = source.slice(source.indexOf("function paintWindowHost("));
  expect(paint.slice(0, paint.indexOf("function eachDescendantCanvas"))).toContain(
    "!hostPresented(host)",
  );
  // A minimized window never damages the desktop it is not drawn on.
  const invalidate = source.slice(source.indexOf("export function invalidateHostedDescendant("));
  expect(invalidate.slice(0, 700)).toContain("hostSeenOnDesktop(host) && _screenHost");
  // A live off-desktop host must not recomposite the desktop via changedElements.
  expect(source).toContain("screenPaintIsOffDesktopOnly(ev)");
});

test("mirror capture clones are marked drawable before waiting for paint records", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const body = source.slice(source.indexOf("export async function snapshotDesktopComposite("));
  const markAt = body.indexOf("markDrawable(clone);");
  const appendAt = body.indexOf("mirror.appendChild(clone);");
  const waitAt = body.indexOf("await nextFrame();");
  expect(markAt).toBeGreaterThan(-1);
  expect(markAt).toBeLessThan(appendAt);
  expect(appendAt).toBeLessThan(waitAt);
});

test("desktopLayerRect respects working-area insets and taskbar dock edges", async () => {
  // Mobile top taskbar: desktop icons start below the 40px bar.
  expect(desktopLayerRect(390, 844, { left: 0, top: 40, width: 390, height: 804 }, null)).toEqual({
    left: 0,
    top: 40,
    width: 390,
    height: 804,
  });
  // Desktop bottom taskbar: desktop icons sit above the 28px bar.
  expect(desktopLayerRect(1280, 720, { left: 0, top: 0, width: 1280, height: 692 }, null)).toEqual({
    left: 0,
    top: 0,
    width: 1280,
    height: 692,
  });
  // Fallback to taskbar dock before workingArea is installed.
  expect(desktopLayerRect(390, 844, null, { edge: "top", thickness: 40 })).toEqual({
    left: 0,
    top: 40,
    width: 390,
    height: 804,
  });
  expect(desktopLayerRect(1280, 720, null, { edge: "left", thickness: 56 })).toEqual({
    left: 56,
    top: 0,
    width: 1224,
    height: 720,
  });
  // Fallback to full viewport when neither workArea nor dock exists.
  expect(desktopLayerRect(1280, 720, null, null)).toEqual({
    left: 0,
    top: 0,
    width: 1280,
    height: 720,
  });
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const pin = source.slice(
    source.indexOf("function pinDesktopLayers("),
    source.indexOf("export function installDesktopHost("),
  );
  expect(pin).toContain("desktopLayerRect(vw, vh, desktopWorkArea(), _taskbarDock)");
});

// #2888: a window wrapped before the screen host existed kept its host inside
// `#content`, which the screen composite does not paint as a window host.
// Installing the screen host re-wraps every window in `#content`, and a wrap
// of an already-hosted window lifts that host to the screen host.
test("installing the screen host lifts hosts made before it to the screen host", async () => {
  const source = await Bun.file(new URL("./compositor.ts", import.meta.url)).text();
  const wrap = source.slice(
    source.indexOf("export function wrapWindow("),
    source.indexOf("const parent = win.parentNode;"),
  );
  expect(wrap).toContain("if (_screenHost && existing.parentElement !== _screenHost) {");
  expect(wrap).toContain("_screenHost.appendChild(existing);");
  const install = source.slice(source.indexOf("export function installDesktopHost("));
  expect(install).toContain('for (const win of content.querySelectorAll(".yore-window")) {');
});

/** Paint a desktop of plain layers three times, lowest first, as Chrome does:
 *  drawing an element with no box, or not painted yet, throws. Answers what
 *  the last frame drew. */
function paintLayers(layers: { name: string; hidden?: boolean; unpainted?: boolean }[]) {
  class FakeElement {
    hidden = false;
    unpainted = false;
    id = "";
    className = "";
    tagName = "DIV";
    style: Record<string, string | ((name: string) => string)> = {
      getPropertyValue: () => "0",
    };
    classList = { contains: () => false };
    getAttribute() {
      return null;
    }
    hasAttribute() {
      return true;
    }
  }
  class FakeCanvas extends FakeElement {}
  let drawn: string[] = [];
  const context = {
    canvas: {},
    globalAlpha: 1,
    reset() {
      drawn = [];
    },
    drawElementImage(layer: FakeElement) {
      if (layer.hidden || layer.unpainted) throw new Error("No cached paint record for element.");
      drawn.push(layer.id);
    },
  };
  const host = {
    width: 800,
    height: 600,
    getContext: () => context,
    children: layers.map(({ name, hidden = false, unpainted = false }, index) => {
      const layer = Object.assign(new FakeElement(), { id: name, hidden, unpainted });
      layer.style["zIndex"] = String(index);
      return layer;
    }),
  };
  const fakes: Record<string, unknown> = {
    HTMLElement: FakeElement,
    HTMLCanvasElement: FakeCanvas,
    window: { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 },
    document: { body: new FakeElement(), querySelectorAll: () => [] },
    getComputedStyle: () => ({ left: "0px", top: "0px" }),
  };
  const before = Object.keys(fakes).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const [name, value] of Object.entries(fakes))
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    for (let frame = 0; frame < 3; frame++)
      paintScreenHost(host as unknown as Parameters<typeof paintScreenHost>[0]);
    return { drawn, warnings: warned.mock.calls.length };
  } finally {
    warned.mockRestore();
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

test("a hidden sheet dim does not take the windows above it off the desktop", () => {
  // Buzz minimized with a sheet on it: its dim stays in the tree, hidden.
  const painted = paintLayers([
    { name: "content" },
    { name: "dim", hidden: true },
    { name: "top" },
  ]);
  expect(painted).toEqual({ drawn: ["content", "top"], warnings: 0 });
});

test("a layer that cannot be drawn is the only one missing, and is logged once", () => {
  const painted = paintLayers([
    { name: "content" },
    { name: "new", unpainted: true },
    { name: "top" },
  ]);
  expect(painted).toEqual({ drawn: ["content", "top"], warnings: 1 });
});
