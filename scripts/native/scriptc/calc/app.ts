import { promiseFrom } from "../../../../sdk/std/promise.ts";
import { Engine } from "../../../../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../../../apps/calc/view.ts";
import { Window } from "../../../../sdk/gui/internal/widgets/window.ts";
import { windowSystem } from "../../../../sdk/gui/internal/window-system.ts";
import {
  loadCoreFontAssets,
  requireNativeFontRoles,
  WINDOW_TYPOGRAPHY,
} from "../../../../sdk/platform/font-assets.ts";
import {
  NativeSkiaGeometryChanged,
  type createNativeSkiaFromBindings,
} from "../../../../sdk/platform/native/skia/objects.ts";
import {
  mapSdlShortcutKey,
  nativeShortcutModifiers,
} from "../../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import {
  SkiaWidgetRenderer,
  type SkiaLayoutProvider,
  type SkiaTarget,
  type SkiaTree,
} from "../../../../sdk/platform/renderer/skia-renderer-core.ts";
import { SkiaText } from "../../../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../../../sdk/platform/theme-palette.ts";
import { UiEnvironment } from "../../../../sdk/platform/ui-environment.ts";
import { UiKeyboard } from "../../../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../../sdk/platform/ui-scheduler.ts";
import { SingleWindowPolicy } from "../../../renderer/single-window-policy.ts";

function metrics(width: number, height: number) {
  return {
    viewportWidth: width,
    viewportHeight: height,
    containingWidth: width,
    containingHeight: height,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  };
}

function eventValue(values: Float64Array, index: number): number {
  const value = values[index];
  if (value === undefined || !Number.isFinite(value)) throw new Error("Invalid native event field");
  return value;
}

export async function runCalc(
  native: ReturnType<typeof createNativeSkiaFromBindings>,
  layout: SkiaLayoutProvider,
  readAsset: (path: string) => Promise<ArrayBuffer>,
) {
  const fonts = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(native.kit, fonts);
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const renderer = new SkiaWidgetRenderer(layout, "broker");
  const palette = themePalette("light", "blue");
  const peer = native.createWindow(320, 480);
  let status = peer.poll();
  function newSurface() {
    const pixels = status.geometry.surfacePixels;
    const surface = native.kit.MakeSurface(pixels.width, pixels.height);
    if (!surface) throw new Error("Could not allocate Calc's backing surface");
    return surface;
  }
  let dirty = true;
  const assets = {
    async read(path: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const bytes = await readAsset(path);
      signal?.throwIfAborted();
      return new Uint8Array(bytes);
    },
  };
  let surface = newSurface();
  const layoutEnvironment = {
    metrics: metrics(status.geometry.geometry.width, status.geometry.geometry.height),
    typography: WINDOW_TYPOGRAPHY,
  };
  const target: SkiaTarget = {
    assets,
    editingHost: {
      keyboardPlatform: "mac",
      readClipboard: () => peer.readClipboardText(),
      writeClipboard: (value) => peer.writeClipboardText(value),
      textInput: (rect, active) => {
        peer.textInput(rect, active);
      },
    },
    kit: native.kit,
    get surface() {
      return surface;
    },
    pictureContext: native.kit,
    text,
    palette,
    colorScheme: "light" as const,
    clock: scheduler,
    reducedMotion: true,
    get scale() {
      return status.geometry.geometry.scale;
    },
    left: 16,
    top: 16,
    environment: layoutEnvironment,
    invalidate() {
      dirty = true;
    },
  };
  const trees: SkiaTree[] = [];
  let pointerOwner: SkiaTree | undefined;
  let policy: SingleWindowPolicy | undefined;
  const environment = new UiEnvironment(
    {
      scheduler,
      keyboard,
      textInput: true,
      geometry: { read: () => status.geometry.geometry, subscribe: () => () => {} },
      assets,
      fonts: {
        ready(roles) {
          return promiseFrom(() => {
            requireNativeFontRoles<string>(fonts, roles);
          });
        },
      },
      preferences: {
        read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: {
        open() {
          throw new Error("Calc has no external link handler");
        },
      },
    },
    (widget, owner, options) => {
      // The window and its popovers are separate roots on the same native surface.
      const mount = widget._mountAsRoot(renderer, target, owner, options);
      const mounted = renderer.tree(
        widget instanceof Window ? windowSystem(widget).frameId() : widget.id,
      );
      trees.push(mounted);
      widget.own(() => {
        const index = trees.indexOf(mounted);
        if (index >= 0) trees.splice(index, 1);
        if (pointerOwner === mounted) pointerOwner = undefined;
        if (trees.length === 1) policy?.restoreInputLead();
        dirty = true;
      });
      dirty = true;
      return mount;
    },
  );
  const root = new Window({ frame: CALC_FRAME_OPTIONS });
  const engine = new Engine();
  try {
    environment.mount(root);
    policy = new SingleWindowPolicy(root);
    policy.restore();
    mountCalc(root, engine);
    root.flush();
    const tree = renderer.tree(windowSystem(root).frameId());
    let previousTime = performance.now();
    for (;;) {
      const next = peer.poll();
      if (next.revision !== status.revision) {
        status = next;
        const replacement = newSurface();
        const previous = surface;
        surface = replacement;
        layoutEnvironment.metrics = metrics(
          status.geometry.geometry.width,
          status.geometry.geometry.height,
        );
        previous.dispose();
        dirty = true;
      }
      const now = performance.now();
      scheduler.advance(Math.min(250, Math.max(0, now - previousTime)));
      previousTime = now;
      let closing = false;
      for (const e of peer.events()) {
        const v = e.values;
        const kind = v[0];
        dirty = true;
        if (kind === 1) {
          closing = true;
          break;
        }
        if (kind === 2 || kind === 3 || kind === 4) {
          const button = v[4] === 3 ? 2 : v[4] === 2 ? 1 : 0;
          let capture: "confirmed" | "refused" | undefined;
          if (kind === 3) {
            try {
              peer.capture(true);
              capture = "confirmed";
            } catch {
              capture = "refused";
            }
          }
          const x = eventValue(v, 2);
          const y = eventValue(v, 3);
          const destination =
            pointerOwner ??
            trees.findLast((candidate) => renderer.pointerHit(candidate, x, y)) ??
            tree;
          if (kind === 3) pointerOwner = destination;
          renderer.pointer(destination, {
            type: kind === 2 ? "move" : kind === 3 ? "down" : "up",
            x,
            y,
            pointerId: 1,
            pointerType: "mouse",
            primary: true,
            button,
            modifiers: nativeShortcutModifiers(eventValue(v, 8)),
            streamCapture: capture,
          });
          if (kind === 4) {
            pointerOwner = undefined;
            peer.capture(false);
          }
        } else if (kind === 6 || kind === 7) {
          const location = v[15];
          if (location !== 0 && location !== 1 && location !== 2 && location !== 3)
            throw new Error("Invalid native key location");
          const key = mapSdlShortcutKey({
            phase: kind === 6 ? 1 : 2,
            location,
            scancode: eventValue(v, 7),
            keycode: eventValue(v, 6),
            raw: eventValue(v, 13),
            modifiers: eventValue(v, 8),
            repeat: v[9] !== 0,
          });
          if (key.status === "mapped") {
            const value = key.value;
            const editor = renderer.editingTarget();
            keyboard.dispatch({
              kind: value.kind,
              key: value.key,
              code: value.code,
              keyCode: value.keyCode,
              location: value.location,
              repeat: value.repeat,
              ...value.modifiers,
              inText: editor !== null,
              inMultilineText: editor?.multiline ?? false,
              composing: editor?.composing ?? false,
              consume() {},
              preventDefault() {},
            });
          }
        } else if (kind === 8) {
          renderer.textInput({ type: "text", text: e.text });
        } else if (kind === 9) {
          const offset = (count: number) =>
            Array.from(e.text).slice(0, Math.max(0, count)).join("").length;
          const start = eventValue(v, 13);
          renderer.textInput({
            type: "preedit",
            text: e.text,
            start: offset(start),
            length: offset(start + Math.max(0, eventValue(v, 14))) - offset(start),
          });
        } else if (kind === 10 || kind === 11) {
          renderer.textInput({ type: "focus", focused: kind === 11 });
          if (kind === 10) {
            renderer.pointer(pointerOwner ?? tree, {
              type: "cancel",
              x: 0,
              y: 0,
              pointerId: 1,
              pointerType: "mouse",
              primary: true,
            });
            pointerOwner = undefined;
            keyboard.captureCancellation().finish();
            for (const mounted of trees) renderer.observeHostBlur(mounted);
          }
          policy.setActive(kind === 11);
        }
      }
      if (closing || policy.state.closed) break;
      root.flush();
      tree.flush();
      if (dirty) {
        dirty = false;
        try {
          const frame = peer.acquireFrame(status.geometry);
          try {
            if (renderer.drawSurface(target, trees).drawn) {
              const image = surface.makeImageSnapshot();
              try {
                frame.surface.getCanvas().drawImage(image, 0, 0);
              } finally {
                image.delete();
              }
              if (!frame.present()) dirty = true;
            } else {
              dirty = true;
            }
          } finally {
            frame.release();
          }
        } catch (error) {
          if (!(error instanceof NativeSkiaGeometryChanged)) throw error;
          dirty = true;
        }
      }
      await new Promise<void>((done) => setTimeout(done, 8));
    }
  } finally {
    policy?.dispose();
    environment.dispose();
    try {
      await environment.retirement.settled();
    } finally {
      surface.dispose();
      peer.dispose();
      scheduler.dispose();
      keyboard.dispose();
      try {
        await text.layoutsSettled();
      } finally {
        text.dispose();
      }
    }
  }
}
