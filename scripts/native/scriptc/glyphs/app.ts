import { promiseFrom } from "../../../../sdk/std/promise.ts";
import { writeFileSync } from "node:fs";
import type { createNativeSkiaFromBindings } from "../../../../sdk/platform/native/skia/objects.ts";
import { NativeSkiaGeometryChanged } from "../../../../sdk/platform/native/skia/objects.ts";
import type { StorageHost } from "../../../../sdk/platform/storage-host.ts";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { bindPreferences } from "../../../../sdk/platform/preferences.ts";
import { createAppearancePreferences } from "../../../../sdk/system/appearance/internal/preferences.ts";
import { createSkiaDesktopEnvironment } from "../../../../sdk/platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../../../sdk/platform/renderer/skia-text.ts";
import {
  loadCoreFontAssets,
  requireNativeFontRoles,
} from "../../../../sdk/platform/font-assets.ts";
import { ManualUiScheduler } from "../../../../sdk/platform/ui-scheduler.ts";
import { UiKeyboard } from "../../../../sdk/platform/ui-keyboard.ts";
import { nativeAssets } from "./assets.ts";
import { createSingleAppWindows } from "./windows.ts";
import { createSingleAppInput } from "./input.ts";
import type { AppOptions } from "./options.ts";
import { readScenario } from "./scenario.ts";
import { bindSingleAppWorkers } from "./workers.ts";
import { nativeExternalLinks } from "../../external-links.ts";
import { visibleAssets, waitForAssets, type AssetWaitReceipt } from "./readiness.ts";

import type { ToolkitAppContext } from "../../../../sdk/system/windows/toolkit.ts";

export interface SingleAppInstance {
  show(): unknown;
  hide(): void;
  onQuit(): void | Promise<void>;
}
export type SingleAppFactory = (context: ToolkitAppContext) => SingleAppInstance;

type Backend = ReturnType<typeof createNativeSkiaFromBindings>;

/** Shared real app/window/render lifecycle. Only backend and storage realization differ. */
export async function runSingleApp(
  createBackend: () => Backend,
  storage: StorageHost,
  options: AppOptions,
  factory: SingleAppFactory,
  runtime: "scriptc" | "bun-native-reference",
): Promise<void> {
  const cleanups: Array<() => unknown> = [];
  let failure: unknown;
  let failed = false;
  try {
    cleanups.push(bindStorageHost(storage));
    cleanups.push(bindSingleAppWorkers());
    const assets = nativeAssets(options.assets);
    // Read all actual core faces before admitting a window.
    const fonts = await loadCoreFontAssets(
      async (path) => new Uint8Array(await assets.read(path)).buffer,
    );
    const native = createBackend();
    const nativeDisposal: { dispose(): unknown } = native;
    cleanups.push(() => nativeDisposal.dispose());
    const window = native.createWindow(640, 540);
    const windowDisposal: { dispose(): unknown } = window;
    cleanups.push(() => windowDisposal.dispose());
    let state = window.poll();
    const preferences = createAppearancePreferences(storage, state);
    cleanups.push(() => {
      preferences.dispose();
    });
    cleanups.push(bindPreferences(preferences));
    const scheduler = new ManualUiScheduler();
    cleanups.push(() => {
      scheduler.dispose();
    });
    const keyboard = new UiKeyboard();
    cleanups.push(() => {
      keyboard.dispose();
    });
    const text = new SkiaText(native.kit, fonts);
    cleanups.push(async () => {
      try {
        await text.layoutsSettled();
      } finally {
        text.dispose();
      }
    });
    let requestedCapture: string | null = null;
    let presentedFrames = 0;
    const host = await createSkiaDesktopEnvironment({
      kit: native.kit,
      pictureContext: native.kit,
      text: { ownership: "supplied", value: text },
      services: {
        ownership: "supplied",
        value: {
          textInput: true,
          scheduler,
          keyboard,
          assets,
          preferences,
          fonts: {
            ready(roles) {
              return promiseFrom(() => {
                requireNativeFontRoles<string>(fonts, roles);
              });
            },
          },
          links: nativeExternalLinks((error) => {
            console.error(`[${runtime}] external link failed`, error);
          }),
        },
      },
      editingHost: {
        keyboardPlatform: "mac",
        readClipboard: () => window.readClipboardText(),
        writeClipboard: (value) => window.writeClipboardText(value),
        readClipboardHtml: () => window.readClipboardHtml(),
        writeClipboardRich: (value, html) => window.writeClipboardRich(value, html),
        textInput: (rect, active) => {
          window.textInput(rect, active);
        },
      },
      presentation: {
        geometry: state.geometry,
        acquireFrame(geometry) {
          try {
            const frame = window.acquireFrame(geometry);
            return {
              ...frame,
              present(damage) {
                const shown = frame.present(damage);
                if (shown) presentedFrames++;
                return shown;
              },
            };
          } catch (error) {
            if (error instanceof NativeSkiaGeometryChanged) return null;
            throw error;
          }
        },
      },
      postDraw(receipt) {
        if (!requestedCapture) return;
        const image = receipt.frame.surface.makeImageSnapshot();
        try {
          const png = image.encodeToBytes();
          if (!png) throw new Error("Native PNG encoding failed");
          writeFileSync(requestedCapture, png);
          console.log(`[${runtime}] capture ${requestedCapture}`);
          requestedCapture = null;
        } finally {
          image.delete();
        }
      },
    });
    cleanups.push(async () => {
      host.dispose();
      await host.environment.retirement.settled();
    });
    host.environment.attachHostServices({
      widgetState: {
        read: (key) => storage.local.get(key),
        write(key, value) {
          if (value === null) storage.local.delete(key);
          else storage.local.set(key, value);
        },
      },
    });
    const windows = createSingleAppWindows(options.app, host.environment);
    cleanups.push(() => {
      windows.dispose();
    });
    const input = createSingleAppInput(host, windows.system, keyboard, window);
    cleanups.push(() => {
      input.dispose();
    });
    const app = factory(windows.context);
    let appRetired = false;
    async function retireApp(): Promise<void> {
      if (appRetired) return;
      appRetired = true;
      try {
        await app.onQuit();
      } finally {
        windows.dispose();
      }
    }
    cleanups.push(retireApp);
    await app.show();
    console.log(`[${runtime}] ${options.app} factory shown; assets=${options.assets}`);
    let running = true;
    const started = performance.now();
    async function tick(): Promise<void> {
      const next = window.poll();
      preferences.updateOs(next);
      if (next.revision !== state.revision) {
        host.updateGeometry(next.geometry);
        windows.resize(next.geometry.geometry.width, next.geometry.geometry.height);
      }
      state = next;
      for (const event of window.events()) if (input.dispatch(event) === "quit") running = false;
      if (windows.context.windows.windows().length === 0) running = false;
      const elapsed = performance.now() - started;
      scheduler.advance(Math.max(0, elapsed - scheduler.now()));
      await new Promise<void>((done) => setTimeout(done, 16));
    }
    const lifecycleCommands: string[] = [];
    const assetWaits: AssetWaitReceipt[] = [];
    function assetsFor(tree: Parameters<typeof visibleAssets>[0]) {
      const geometry = state.geometry.geometry;
      return visibleAssets(tree, geometry.width, geometry.height);
    }
    function checkpoint(image?: string, snapshot?: string): Promise<void> {
      return promiseFrom(() => {
        if (image) {
          requestedCapture = image;
          host.drawNow();
          if (requestedCapture) throw new Error("Capture had no acquired native frame");
        }
        if (snapshot) {
          const roots = host.inputRoots.snapshot().roots.map((root) => {
            const tree = host.renderer.tree(root.rootId);
            const assets = assetsFor(tree);
            const nodes: object[] = [];
            tree.scene.walkPaintOrder((node) =>
              nodes.push({
                id: node.id,
                kind: node.kind,
                parent: node.parent,
                children: node.children,
                state: node.state,
                rect: tree.rect(node.id),
                asset: assets.find((asset) => asset.id === node.id),
                scrollOffset: tree.scrollOffsets.get(node.id) ?? { left: 0, top: 0 },
                ...(node.state.interactions.scroll
                  ? { scrollViewport: tree.scrollMetrics(node.id) }
                  : {}),
              }),
            );
            return { rootId: root.rootId, visible: tree.visible, focus: tree.focus, nodes };
          });
          writeFileSync(
            snapshot,
            JSON.stringify(
              {
                schema: 1,
                runtime,
                app: options.app,
                inputSource: options.scenario ? "synthetic-sdl-decoder" : "sdl",
                lifecycleCommands,
                presentedFrames,
                assetWaits,
                editingTarget: host.renderer.editingTarget(),
                geometry: state.geometry,
                roots,
              },
              null,
              2,
            ),
          );
        }
      });
    }
    if (options.scenario) {
      for (const step of readScenario(options.scenario)) {
        console.log(`[${runtime}] scenario ${step.type}`);
        switch (step.type) {
          case "input":
            if (
              input.dispatch({ values: new Float64Array(step.values), text: step.text }) === "quit"
            )
              running = false;
            await tick();
            break;
          case "wait":
            for (let frame = 0; frame < step.frames; frame++) await tick();
            break;
          case "wait-for-text": {
            let found = false;
            const wasFound = () => found;
            for (let frame = 0; frame < step.maxFrames; frame++) {
              await tick();
              for (const root of host.inputRoots.snapshot().roots) {
                const tree = host.renderer.tree(root.rootId);
                tree.scene.walkPaintOrder((node) => {
                  if (node.state.content.text === step.text) found = true;
                });
              }
              if (wasFound()) break;
            }
            if (!wasFound())
              throw new Error(
                `Text did not appear within ${String(step.maxFrames)} frames: ${step.text}`,
              );
            break;
          }
          case "wait-for-assets":
            assetWaits.push(
              await waitForAssets(
                step.maxFrames,
                () =>
                  host.inputRoots
                    .snapshot()
                    .roots.flatMap((root) => assetsFor(host.renderer.tree(root.rootId))),
                tick,
                () => {
                  host.drawNow();
                },
                () => presentedFrames,
              ),
            );
            break;
          case "resize":
            window.resize(step.width, step.height);
            await tick();
            break;
          case "hide":
            lifecycleCommands.push("hide");
            app.hide();
            await tick();
            break;
          case "show":
            lifecycleCommands.push("show");
            await app.show();
            await tick();
            break;
          case "dispose":
            lifecycleCommands.push("dispose");
            await retireApp();
            running = false;
            await tick();
            break;
          case "checkpoint":
            await checkpoint(step.image, step.snapshot);
            break;
        }
      }
      if (options.frames === 0) running = false;
    }
    for (let frame = 0; running && (options.frames === 0 || frame < options.frames); frame++)
      await tick();
    await checkpoint(options.capture, options.snapshot);
  } catch (error) {
    failed = true;
    failure = error;
  }
  const errors: unknown[] = failed ? [failure] : [];
  for (let index = cleanups.length - 1; index >= 0; index--) {
    try {
      const cleanup = cleanups[index];
      if (!cleanup) throw new Error("Native app cleanup entry is missing");
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Native single-app lifetime failed");
  console.log(`[${runtime}] clean shutdown`);
}
