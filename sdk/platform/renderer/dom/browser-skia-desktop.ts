import { promiseFrom } from "../../../std/promise.ts";
import { currentSkiaFrameStart, noteSkiaGpuTime, profileSkiaPhase } from "../skia-performance.ts";
import { storageHost } from "../../storage-host.ts";
import { flagLog } from "../../perf-debug.ts";
import { browserVideoSurfaces } from "./browser-video-surface.ts";
import { createBrowserCanvasKitLoader, createCanvasPresentation } from "./canvas-presentation.ts";
import type { GpuFrameTimer } from "./gpu-frame-timer.ts";
import {
  onRemoteDesktopControlChange,
  remoteDesktopControlActive,
  remoteDesktopPointerLockDelegate,
} from "../../desktop-remote-input.ts";
import { canvasKitEffectMeshBackend } from "../canvaskit-effect-mesh.ts";
import { loadCoreFontAssets, requireNativeFontRoles } from "../../font-assets.ts";
import { createBrowserUiServices } from "./browser-ui-services.ts";
import { requestCanvasPointerStreamCapture } from "./canvas-ui-environment.ts";
import { cssCursor } from "./css-cursor.ts";
import { createBrowserWorkerSurfaces } from "./browser-worker-surfaces.ts";
import type { SkiaPointerLockHost } from "../skia-renderer.ts";
import { SkiaText } from "../skia-text.ts";
import { preloadLayoutThread } from "../skia-layout-thread.ts";
import { layoutThreadMode } from "../threaded-scene-layout.ts";
import { consoleMissingGlyphSink } from "../skia-paragraph.ts";
import {
  createSkiaDesktopEnvironment,
  type SkiaDesktopEnvironment,
  type SkiaDesktopGeometry,
} from "../skia-desktop-environment.ts";
import {
  skiaDesktopBackgroundAt,
  skiaPointerCursorAt,
  type SkiaKeyDelivery,
} from "../skia-desktop-queries.ts";
import { UiKeyboard } from "../../ui-keyboard.ts";
import { admittedText, type TypedText } from "../../typed-text.ts";
import { isApplePlatform } from "../../system-info.ts";
import { editorClipboardChord, type EditorKeyboardPlatform } from "../editor-key.ts";
import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../desktop-input-routing.ts";
import type { KeyDispatchResult } from "../../keyboard.ts";
import { createAudioMedia } from "../../media.ts";
import type { EventModifiers } from "../types.ts";
import type { DesktopCaptureSource } from "../../desktop-capture.ts";
import { encodeCanvasPng, readCanvasPixels } from "./canvas-capture.ts";
import { decodeDesktopPng } from "./desktop-image.ts";

// The browser host for the Skia desktop: the whole desktop drawn into one
// full-page CanvasKit canvas — the realization the native host draws into its
// window — with DOM pointer, wheel, key and IME composition events adapted
// into plain samples. Mechanism only: the composition root (shell) routes the
// samples through the shared DesktopInputRouter and owns every policy.

const CJK_FONT_ID = "browser-noto-sans-cjk";
const CJK_FONT_PATH = "fonts/NotoSansCJKjp-Regular.otf";
const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const EMOJI_FONT_ID = "browser-noto-color-emoji";
const EMOJI_FONT_PATH = "fonts/Noto-COLRv1.ttf";
const EMOJI_SCRIPT = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/** Where the host delivers adapted input. Each answers whether it was used. */
export interface BrowserSkiaDesktopInput {
  pointer(sample: DesktopPointerSample): boolean;
  wheel(sample: DesktopWheelSample): boolean;
  key(sample: DesktopKeySample): KeyDispatchResult | null;
  /** Whether typed or composed text goes to the focused widget now. */
  admitsText(): boolean;
  /** The page lost the keyboard or a pointer stream ended without a sample. */
  cancelPointer(pointerId: number): void;
  /** The browser window lost focus: every live input session ends. */
  blur(): void;
  /** Geometry changed. `publish` must run inside the router's recovery. */
  resize(publish: () => void): void;
}

export interface BrowserSkiaDesktop {
  readonly host: SkiaDesktopEnvironment;
  readonly capture: DesktopCaptureSource;
  readonly imageDecoder: { decode: typeof decodeDesktopPng };
  /** The desktop's keyboard authority: `services.keyboard` registers here. */
  readonly keyboard: UiKeyboard;
  /** The key event being delivered, for the keyboard ingress. */
  keyDelivery(this: void): SkiaKeyDelivery | null;
  backgroundAt(x: number, y: number): boolean;
  /** Start delivering DOM input. Call once the router exists. */
  attach(input: BrowserSkiaDesktopInput): () => void;
  dispose(): Promise<void>;
}

function modifiers(event: MouseEvent | KeyboardEvent): EventModifiers {
  return { shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey };
}

function pointerType(event: PointerEvent): DesktopPointerSample["pointerType"] {
  return event.pointerType === "mouse" ||
    event.pointerType === "touch" ||
    event.pointerType === "pen"
    ? event.pointerType
    : "unknown";
}

/** Build the canvas, CanvasKit, fonts and the Skia desktop environment. */
export async function createBrowserSkiaDesktop(
  document: Document = globalThis.document,
): Promise<BrowserSkiaDesktop> {
  const view = document.defaultView;
  if (!view) throw new Error("Canvas desktop requires a browser Window");
  const browserNavigator: {
    readonly clipboard?: Pick<Clipboard, "writeText"> & Partial<Pick<Clipboard, "write">>;
  } = view.navigator;
  const cleanups: Array<() => void | Promise<void>> = [];
  const dispose = async () => {
    const failures: unknown[] = [];
    for (const cleanup of cleanups.splice(0).reverse())
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Canvas desktop teardown failed");
  };
  try {
    const canvas = document.createElement("canvas");
    const paintListeners = new Set<() => void>();
    canvas.id = "yore-skia-desktop";
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", "Yore desktop (Skia canvas)");
    canvas.style.cssText =
      "position:fixed;inset:0;width:100%;height:100%;display:block;outline:none;touch-action:none";
    document.body.append(canvas);
    cleanups.push(() => {
      canvas.remove();
    });
    let lockedCanvas: { id: number; changed: (locked: boolean) => void; remote?: boolean } | null =
      null;
    const pointerLockChange = () => {
      const owner = lockedCanvas;
      if (!owner) {
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        return;
      }
      if (owner.remote) return;
      const locked = document.pointerLockElement === canvas;
      owner.changed(locked);
      if (!locked) lockedCanvas = null;
    };
    const releasePointerLockForRemoteControl = () => {
      if (lockedCanvas) {
        const owner = lockedCanvas;
        lockedCanvas = null;
        if (owner.remote) remoteDesktopPointerLockDelegate()?.exit();
        owner.changed(false);
      }
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    };
    document.addEventListener("pointerlockchange", pointerLockChange);
    cleanups.push(
      onRemoteDesktopControlChange((active) => {
        if (active) releasePointerLockForRemoteControl();
        else if (lockedCanvas?.remote) releasePointerLockForRemoteControl();
      }),
    );
    cleanups.push(() => {
      if (lockedCanvas) {
        if (lockedCanvas.remote) remoteDesktopPointerLockDelegate()?.exit();
        lockedCanvas.changed(false);
        lockedCanvas = null;
      }
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      document.removeEventListener("pointerlockchange", pointerLockChange);
    });
    const pointerLockHost: SkiaPointerLockHost = {
      request(id, changed) {
        if (remoteDesktopControlActive()) {
          const delegate = remoteDesktopPointerLockDelegate();
          if (delegate) {
            if (document.pointerLockElement === canvas) document.exitPointerLock();
            if (lockedCanvas && lockedCanvas.id !== id) lockedCanvas.changed(false);
            lockedCanvas = { id, changed, remote: true };
            delegate.request((locked) => {
              if (lockedCanvas?.id !== id || !lockedCanvas.remote) return;
              if (!locked) lockedCanvas = null;
              changed(locked);
            });
            return;
          }
          const alreadyOwned = lockedCanvas?.id === id;
          releasePointerLockForRemoteControl();
          if (!alreadyOwned) changed(false);
          return;
        }
        if (lockedCanvas && lockedCanvas.id !== id) lockedCanvas.changed(false);
        lockedCanvas = { id, changed };
        try {
          void Promise.resolve(canvas.requestPointerLock()).catch(() => {
            if (lockedCanvas?.id === id) {
              lockedCanvas = null;
              changed(false);
            }
          });
        } catch {
          lockedCanvas = null;
          changed(false);
        }
      },
      exit(id) {
        if (lockedCanvas?.id !== id) return;
        const owner = lockedCanvas;
        lockedCanvas = null;
        if (owner.remote) remoteDesktopPointerLockDelegate()?.exit();
        owner.changed(false);
        if (document.pointerLockElement === canvas) document.exitPointerLock();
      },
    };
    // IME and text land in this field while a Skia editor has focus; the
    // editing session, not the field, holds the text.
    const field = document.createElement("textarea");
    field.tabIndex = -1;
    field.setAttribute("aria-hidden", "true");
    field.setAttribute("autocomplete", "off");
    field.setAttribute("autocapitalize", "off");
    // Always verbatim: a keyboard correcting this field would rewrite text
    // the editing session, not the field, holds.
    field.setAttribute("autocorrect", "off");
    field.spellcheck = false;
    field.style.cssText =
      "position:fixed;left:0;top:0;width:1px;height:1em;padding:0;border:0;margin:0;opacity:0;resize:none;overflow:hidden;pointer-events:none;white-space:pre";
    document.body.append(field);
    cleanups.push(() => {
      field.remove();
    });

    const kit = await createBrowserCanvasKitLoader(document)();
    const workerSurfaces = createBrowserWorkerSurfaces(kit);
    cleanups.push(() => {
      workerSurfaces.dispose();
    });
    // A page has no system fonts to hand CanvasKit, so a document's named
    // families (Page's Times New Roman) resolve to bundled faces instead.
    const fonts = await loadCoreFontAssets(
      async (path) => {
        const response = await view.fetch(new URL(path, document.baseURI));
        if (!response.ok) throw new Error(`Font ${path}: HTTP ${String(response.status)}`);
        return response.arrayBuffer();
      },
      { documentFamilies: true },
    );
    let redrawForFont: (() => void) | null = null;
    let fontLoadedBeforeHost = false;
    const fallbackLoads = new Map<string, Promise<void>>();
    const text = new SkiaText(kit, fonts, {
      missingGlyphs(missing) {
        const character = String.fromCodePoint(missing.codePoint);
        const fallback = CJK_SCRIPT.test(character)
          ? { id: CJK_FONT_ID, path: CJK_FONT_PATH }
          : EMOJI_SCRIPT.test(character)
            ? { id: EMOJI_FONT_ID, path: EMOJI_FONT_PATH }
            : null;
        if (!fallback) {
          consoleMissingGlyphSink(missing);
          return;
        }
        // The browser host fetches each missing script face once, on demand.
        if (fallbackLoads.has(fallback.id)) return;
        const load = (async () => {
          const response = await view.fetch(new URL(fallback.path, document.baseURI));
          if (!response.ok)
            throw new Error(`Font ${fallback.path}: HTTP ${String(response.status)}`);
          await text.registerFallbackFont(fallback.id, await response.arrayBuffer());
          if (redrawForFont) redrawForFont();
          else fontLoadedBeforeHost = true;
        })().catch((error: unknown) => {
          console.error(`[skia-font] ${fallback.id} fallback failed`, error);
        });
        fallbackLoads.set(fallback.id, load);
      },
    });
    cleanups.push(async () => {
      await text.layoutsSettled();
      text.dispose();
    });
    // The first large window otherwise pays for the worker module graph,
    // CanvasKit and fonts before its first layout can start. Do this only
    // after an actual desktop presentation, outside that frame's work.
    let preloadIdle: number | null = null;
    let releasePreload = () => {};
    const afterFirstPaint = () => {
      paintListeners.delete(afterFirstPaint);
      preloadIdle = view.requestIdleCallback(() => {
        preloadIdle = null;
        if (layoutThreadMode() === "off") return;
        try {
          releasePreload = preloadLayoutThread(text.fontAssets, text.fontRevision);
        } catch (error) {
          // Speculative startup must not prevent a later ordinary attach.
          console.warn("[skia-layout] preload failed", error);
        }
      });
    };
    // Hosts without an idle callback retain on-demand initialization.
    if (typeof view.requestIdleCallback === "function") paintListeners.add(afterFirstPaint);
    cleanups.push(() => {
      paintListeners.delete(afterFirstPaint);
      if (preloadIdle !== null) view.cancelIdleCallback(preloadIdle);
      releasePreload();
    });
    const keyboard = new UiKeyboard();
    const browser = createBrowserUiServices(canvas, {
      keyboard: {
        registrations: { push: keyboard.push, pushRoute: keyboard.pushRoute },
        dispose: () => {
          keyboard.dispose();
        },
      },
      fonts: {
        ready: (families) => {
          return promiseFrom(() => {
            requireNativeFontRoles(fonts, families);
          });
        },
      },
    });
    cleanups.push(() => {
      browser.dispose();
    });

    let virtualSize: { readonly width: number; readonly height: number } | null = null;
    let resizeRunner: ((publish: () => void) => void) | null = null;
    const measure = (): SkiaDesktopGeometry => {
      const base = browser.services.geometry.read();
      const width = Math.max(1, virtualSize?.width ?? base.width);
      const height = Math.max(1, virtualSize?.height ?? base.height);
      const scale = virtualSize ? 1 : base.scale;
      return {
        geometry: { width, height, scale },
        surfacePixels: {
          width: Math.ceil(width * scale),
          height: Math.ceil(height * scale),
        },
      };
    };
    let geometry = measure();
    const applyGeometry = (next: SkiaDesktopGeometry) => {
      if (
        next.surfacePixels.width === geometry.surfacePixels.width &&
        next.surfacePixels.height === geometry.surfacePixels.height &&
        next.geometry.width === geometry.geometry.width &&
        next.geometry.height === geometry.geometry.height &&
        next.geometry.scale === geometry.geometry.scale
      )
        return;
      const publish = () => {
        geometry = next;
        present();
        host.updateGeometry(next);
      };
      if (resizeRunner) resizeRunner(publish);
      else publish();
    };
    let presentation: ReturnType<typeof createCanvasPresentation> | null = null;
    // `localStorage["yore.skia.gpuTimerDebug"]="1"`: time each profiled
    // frame's GPU work (`yoreSkiaPerformance` samples' `gpuMs`;
    // `yoreSkiaGpuTimer.dump()`). Read once, at boot.
    let gpuTimerOn = false;
    try {
      gpuTimerOn = storageHost().local.get("yore.skia.gpuTimerDebug") === "1";
    } catch {
      // No storage bound (a headless host): no timer.
    }
    const exposeGpuTimer = (timer: GpuFrameTimer) => {
      (globalThis as { yoreSkiaGpuTimer?: unknown }).yoreSkiaGpuTimer = {
        dump: () => timer.dump(),
      };
    };
    // The last frames' results arrive after the frames stop: collect once
    // more shortly after each end, so an idle desktop still delivers them.
    let gpuCollect: ReturnType<typeof setTimeout> | undefined;
    const scheduleGpuCollect = (timer: GpuFrameTimer) => {
      if (gpuCollect !== undefined) view.clearTimeout(gpuCollect);
      const poll = (tries: number) => {
        gpuCollect = view.setTimeout(() => {
          gpuCollect = undefined;
          timer.collect();
          if (timer.waiting && tries > 1) poll(tries - 1);
        }, 50);
      };
      poll(20);
    };
    cleanups.push(() => {
      if (gpuCollect !== undefined) view.clearTimeout(gpuCollect);
    });
    let contextLost = false;
    const present = () => {
      presentation?.dispose();
      presentation = null;
      canvas.width = geometry.surfacePixels.width;
      canvas.height = geometry.surfacePixels.height;
      presentation = createCanvasPresentation(canvas, kit, "auto", {
        lost(event) {
          event.preventDefault();
          contextLost = true;
        },
        restored() {
          contextLost = false;
          present();
          host.drawNow();
        },
      });
    };
    present();
    cleanups.push(() => {
      presentation?.dispose();
      presentation = null;
    });
    // The browser dropped the visible canvas's 2D pixels and gave it back
    // blank: the presentation's age is 0 again (canvas-presentation.ts), and
    // an idle desktop draws no frame by itself, so draw one.
    const outputRestored = () => {
      view.requestAnimationFrame(() => {
        if (live && !contextLost) live.drawNow();
      });
    };
    canvas.addEventListener("contextrestored", outputRestored);
    cleanups.push(() => {
      canvas.removeEventListener("contextrestored", outputRestored);
    });

    // Whether a Skia editor holds focus, read from the renderer like the
    // native host's pump does: a window raised back to the front regains its
    // editor without a new focus change, so no callback reports it.
    let editing = false;
    let live: SkiaDesktopEnvironment | null = null;
    let clipboardChord = false;
    let pendingCopy: string | null = null;
    // A rich editor's ⌘C/⌘X: its content is ready only after the editor's
    // ordered input (an await or two), long after the browser's copy event.
    // The event starts the OS write inside the gesture with promised blobs
    // (as the DOM rich editor does), and the editor's rich write fills them.
    let pendingRich: {
      readonly fill: (content: { text: string; html: string }) => void;
      readonly refuse: (error: Error) => void;
      readonly written: Promise<boolean>;
    } | null = null;
    const startRichWrite = (writeClipboard: Clipboard["write"]) => {
      pendingRich?.refuse(new Error("A newer copy replaced this one"));
      let fill!: (content: { text: string; html: string }) => void;
      let refuse!: (error: Error) => void;
      const content = new Promise<{ text: string; html: string }>((yes, no) => {
        fill = yes;
        refuse = no;
      });
      const blob = (type: "text" | "html", mime: string) =>
        content.then((value) => new Blob([value[type]], { type: mime }));
      const plain = blob("text", "text/plain");
      const html = blob("html", "text/html");
      void plain.catch(() => {});
      void html.catch(() => {});
      let write: Promise<void>;
      try {
        write = writeClipboard([new ClipboardItem({ "text/plain": plain, "text/html": html })]);
      } catch (error) {
        // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        write = Promise.reject(error);
      }
      const written = write.then(
        () => true,
        (error: unknown) => {
          console.warn("[skia-desktop] clipboard write failed", error);
          return false;
        },
      );
      const entry = { fill, refuse, written };
      pendingRich = entry;
      // A missing editor response is still bounded. An empty selection calls
      // emptyRichSelection below and refuses this write immediately.
      setTimeout(() => {
        if (pendingRich !== entry) return;
        pendingRich = null;
        refuse(new Error("No rich content arrived for this copy"));
      }, 5000);
    };
    // The pointer's last place, so a frame can re-read the cursor under it:
    // content (a guest program's cursor) may change it with no motion.
    let pointerAt: { x: number; y: number } | null = null;
    let syncCursorAtPointer = () => {};
    let lastCaretLeft = "";
    let lastCaretTop = "";
    let lastCaretHeight = "";
    const syncEditing = (fromGesture = false) => {
      const target = live?.renderer.editingTarget() ?? null;
      editing = target !== null;
      if (target?.caret) {
        const left = `${String(target.caret.left)}px`;
        const top = `${String(target.caret.top)}px`;
        const height = `${String(Math.max(1, target.caret.height))}px`;
        if (left !== lastCaretLeft) field.style.left = lastCaretLeft = left;
        if (top !== lastCaretTop) field.style.top = lastCaretTop = top;
        if (height !== lastCaretHeight) field.style.height = lastCaretHeight = height;
      }
      const active = document.activeElement;
      if (editing) {
        // On coarse-pointer devices (iPad/touch), only move DOM focus to the
        // hidden textarea inside a user gesture so boot/redraw never pops up
        // the virtual keyboard or triggers Safari's dictation bar loop.
        const allowFieldFocus = fromGesture || !(browser.services.pointer?.coarse?.() ?? false);
        if (allowFieldFocus && (active === canvas || active === document.body))
          field.focus({ preventScroll: true });
      } else if (active === field) canvas.focus({ preventScroll: true });
    };
    const keyboardPlatform: EditorKeyboardPlatform = isApplePlatform() ? "mac" : "other";
    const host: SkiaDesktopEnvironment = await createSkiaDesktopEnvironment({
      kit,
      workerSurfaces,
      pointerLockHost,
      audioMedia: createAudioMedia,
      videoMedia: browserVideoSurfaces(kit, () => presentation?.gpu === true),
      effects: canvasKitEffectMeshBackend(kit, () => !contextLost && presentation?.gpu === true),
      editingHost: {
        keyboardPlatform,
        // The browser clipboard is asynchronous and the editor asks for it
        // synchronously, so the clipboard chords are left to the browser:
        // its `paste` event lands in the text field as typed text, and its
        // `copy`/`cut` event takes the editor's text (`clipboardChord`).
        readClipboard: () => null,
        writeClipboard(value) {
          if (clipboardChord && document.activeElement === field) {
            // The browser's copy/cut event follows this key and carries it.
            // Should none come (a synthetic key with no editing command), the
            // text still goes out asynchronously rather than being lost.
            pendingCopy = value;
            setTimeout(() => {
              if (pendingCopy !== value) return;
              pendingCopy = null;
              void browserNavigator.clipboard?.writeText(value).catch((error: unknown) => {
                console.warn("[skia-desktop] clipboard write failed", error);
              });
            });
            return true;
          }
          // No copy event will follow (a menu's Copy): write asynchronously,
          // and do not report a write the browser has not confirmed, since a
          // cut would then delete text that never reached the clipboard.
          void browserNavigator.clipboard?.writeText(value).catch((error: unknown) => {
            console.warn("[skia-desktop] clipboard write failed", error);
          });
          return false;
        },
        // A rich editor's Copy and Cut offer text and HTML, and the answer is
        // the write's promise: a Cut deletes once the browser has taken the
        // content, never when it refused it. For ⌘C/⌘X the browser's copy
        // event already started the write (`startRichWrite`); this fills it.
        // A menu row's write starts here.
        writeClipboardRich(text, html) {
          const pending = pendingRich;
          if (pending) {
            pendingRich = null;
            pending.fill({ text, html });
            return pending.written;
          }
          const clipboard = browserNavigator.clipboard;
          if (!clipboard?.write || typeof ClipboardItem === "undefined")
            return this.writeClipboard(text);
          return clipboard
            .write([
              new ClipboardItem({
                "text/plain": new Blob([text], { type: "text/plain" }),
                "text/html": new Blob([html], { type: "text/html" }),
              }),
            ])
            .then(
              () => true,
              (error: unknown) => {
                console.warn("[skia-desktop] clipboard write failed", error);
                return false;
              },
            );
        },
        emptyRichSelection() {
          const pending = pendingRich;
          if (!pending) return;
          pendingRich = null;
          pending.refuse(new Error("The rich copy selection is empty"));
        },
        textInput: () => {
          syncEditing(false);
        },
      },
      text: { ownership: "supplied", value: text },
      services: {
        ownership: "supplied",
        value: (({ geometry: _geometry, ...services }) => services)(browser.services),
      },
      presentation: {
        geometry,
        acquireFrame() {
          if (contextLost || !presentation) return null;
          const frame = presentation;
          // GPU time of the frame's GL work, from acquire to the surface
          // flush (gpu-frame-timer.ts), while frames are being profiled.
          const key = gpuTimerOn ? currentSkiaFrameStart() : undefined;
          const timer =
            key === undefined
              ? null
              : frame.gpuTimer(noteSkiaGpuTime, (line) => {
                  console.info(line);
                });
          if (timer && key !== undefined) {
            timer.begin(key);
            exposeGpuTimer(timer);
          }
          let recording = timer;
          return {
            surface: frame.surface,
            // 1 once this backing presented a frame. A new presentation
            // (first frame, resize, WebGL context restore) starts at 0.
            bufferAge: frame.bufferAge(),
            present(damage) {
              // The renderer flushed the surface, with the damage's bounds,
              // as the frame's last GL work (the desktop cube's paint is
              // flushed by the environment): the query ends here, before
              // the 2D copy, which it never covered.
              const query = recording;
              if (query) {
                recording = null;
                query.end();
                scheduleGpuCollect(query);
              }
              frame.present(damage);
              // Only when pixels changed: the first-paint preload and
              // desktop capture's onChanged.
              for (const listener of paintListeners) listener();
            },
            release() {
              // A frame released unpresented (nothing changed, or it failed)
              // still ends its query; its result is dropped.
              recording?.end(false);
              recording = null;
            },
          };
        },
      },
      // Every drawn frame, presented or not: a frame whose damage is empty
      // skips present, but the focused editor and the cursor under the
      // pointer (a hover that changes only the cursor) still follow it.
      // postDraw runs before present, on purpose: neither sync reads the
      // presented pixels (only the renderer's state, final once the frame
      // is drawn), and the 2D copy should not wait for either.
      postDraw() {
        syncEditing(false);
        profileSkiaPhase("cursor", syncCursorAtPointer);
      },
    });
    live = host;
    redrawForFont = () => {
      view.requestAnimationFrame(() => {
        if (live && !contextLost) host.drawNow();
      });
    };
    // Font completion can run inside host creation before this point.
    const fontCompleted = () => fontLoadedBeforeHost;
    if (fontCompleted()) redrawForFont();
    cleanups.push(async () => {
      live = null;
      const failures: unknown[] = [];
      try {
        host.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        await host.environment.retirement.settled();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Canvas desktop retirement failed");
    });

    let delivering: KeyboardEvent | null = null;
    const keyDelivery = (): SkiaKeyDelivery | null => {
      const event = delivering;
      return event
        ? {
            preventDefault: () => {
              event.preventDefault();
            },
            stopPropagation: () => {
              event.stopPropagation();
            },
          }
        : null;
    };

    // The cursor of the topmost root under the pointer.
    let realizedCursor: string | null = null;
    const syncCursor = (x: number, y: number) => {
      pointerAt = { x, y };
      const value = skiaPointerCursorAt(host, x, y);
      const serialized = value == null ? null : (cssCursor(value) ?? null);
      if (serialized === realizedCursor) return;
      realizedCursor = serialized;
      if (serialized === null) canvas.style.removeProperty("cursor");
      else canvas.style.setProperty("cursor", serialized);
    };
    syncCursorAtPointer = () => {
      if (pointerAt) syncCursor(pointerAt.x, pointerAt.y);
    };

    const attach = (input: BrowserSkiaDesktopInput) => {
      const listeners: Array<[EventTarget, string, EventListener, AddEventListenerOptions]> = [];
      const listen = <K extends keyof GlobalEventHandlersEventMap>(
        target: EventTarget,
        type: K,
        listener: (event: GlobalEventHandlersEventMap[K]) => void,
        options: AddEventListenerOptions = {},
      ) => {
        target.addEventListener(type, listener as EventListener, options);
        listeners.push([target, type, listener as EventListener, options]);
      };
      const captures = new Set<number>();
      const position = (event: { readonly clientX: number; readonly clientY: number }) => {
        const rect = canvas.getBoundingClientRect();
        return {
          x: ((event.clientX - rect.left) * canvas.clientWidth) / Math.max(1, rect.width),
          y: ((event.clientY - rect.top) * canvas.clientHeight) / Math.max(1, rect.height),
        };
      };
      const pointer = (event: PointerEvent) => {
        if (event.type === "lostpointercapture") {
          if (captures.delete(event.pointerId)) input.cancelPointer(event.pointerId);
          return;
        }
        const type =
          event.type === "pointerdown"
            ? "down"
            : event.type === "pointerup"
              ? "up"
              : event.type === "pointercancel"
                ? "cancel"
                : "move";
        const streamCapture =
          type === "down"
            ? requestCanvasPointerStreamCapture(canvas, event.pointerId)
            : captures.has(event.pointerId)
              ? "confirmed"
              : undefined;
        if (type === "down" && streamCapture === "confirmed") captures.add(event.pointerId);
        const at = position(event);
        try {
          input.pointer({
            type,
            ...at,
            pointerId: event.pointerId,
            // A move with no button change reports -1.
            ...(event.button >= 0 ? { button: event.button } : {}),
            buttons: event.buttons,
            primary: event.isPrimary,
            pressure: event.pressure,
            movementX: event.movementX,
            movementY: event.movementY,
            pointerType: pointerType(event),
            modifiers: modifiers(event),
            streamCapture,
          });
        } finally {
          if (type === "up" || type === "cancel") {
            // Delete first: the release's lostpointercapture is its echo.
            if (captures.delete(event.pointerId))
              try {
                canvas.releasePointerCapture(event.pointerId);
              } catch {
                // Already released by the browser.
              }
          }
          syncEditing(type === "down" || type === "up");
          if (type === "down" && !editing && document.activeElement !== canvas)
            canvas.focus({ preventScroll: true });
          syncCursor(at.x, at.y);
        }
      };
      for (const type of [
        "pointerdown",
        "pointermove",
        "pointerup",
        "pointercancel",
        "lostpointercapture",
      ] as const)
        listen(canvas, type, pointer);
      // Focus is the desktop's to give (the canvas or the text field), and
      // the canvas has no browser context menu or text selection.
      listen(canvas, "mousedown", (event: MouseEvent) => {
        event.preventDefault();
      });
      // The page's desktop-menu listeners classify a right click by its DOM
      // target, which here is always the canvas. Only a click on the bare
      // desktop reaches them; one on a window or the taskbar is the retained
      // widget's (the router already delivered it).
      listen(
        view,
        "contextmenu",
        (event: MouseEvent) => {
          if (event.target !== canvas) return;
          event.preventDefault();
          const at = position(event);
          if (!skiaDesktopBackgroundAt(host, at.x, at.y)) event.stopImmediatePropagation();
        },
        { capture: true },
      );
      listen(
        canvas,
        "wheel",
        (event: WheelEvent) => {
          event.preventDefault();
          input.wheel({
            ...position(event),
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            unit: event.deltaMode === 1 ? "line" : event.deltaMode === 2 ? "page" : "pixel",
            lineStep: 16,
            modifiers: modifiers(event),
          });
        },
        { passive: false },
      );
      // Safari's trackpad pinch: gesture events with a scale since the
      // gesture began. Each becomes a wheel sample marked `pinch` whose
      // deltaY is −100 × ln(this step's scale), the units of the ctrl-wheel
      // Chromium and Firefox send for the same gesture. The page never zooms.
      let pinchScale = 1;
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
        const options: AddEventListenerOptions = { passive: false };
        const listener = (event: Event): void => {
          event.preventDefault();
          const scale: unknown = Reflect.get(event, "scale");
          const clientX: unknown = Reflect.get(event, "clientX");
          const clientY: unknown = Reflect.get(event, "clientY");
          if (typeof scale !== "number" || typeof clientX !== "number") return;
          if (typeof clientY !== "number" || !(scale > 0)) return;
          if (type === "gesturestart") pinchScale = 1;
          const step = scale / pinchScale;
          pinchScale = scale;
          input.wheel({
            ...position({ clientX, clientY }),
            deltaX: 0,
            deltaY: type === "gesturechange" ? -100 * Math.log(step) : 0,
            unit: "pixel",
            modifiers: {
              shift: Reflect.get(event, "shiftKey") === true,
              alt: Reflect.get(event, "altKey") === true,
              ctrl: Reflect.get(event, "ctrlKey") === true,
              meta: Reflect.get(event, "metaKey") === true,
            },
            pinch: true,
          });
        };
        canvas.addEventListener(type, listener, options);
        listeners.push([canvas, type, listener, options]);
      }
      const key = (event: KeyboardEvent) => {
        // Keys aimed at other page chrome (a crash screen) are not the desktop's.
        const target = event.target;
        if (
          target !== canvas &&
          target !== field &&
          target !== document.body &&
          target !== document.documentElement &&
          target !== view
        )
          return;
        // A key event with neither a key nor a code names no key (CDP's
        // Input.dispatchKeyEvent without either sends one): nothing to route,
        // and the router refuses a sample without an identity.
        if (!event.key && !event.code) return;
        // localStorage["yore.codeEditor.inputDebug"]="1": each key, where the
        // browser sent it, and whether the text field (the editor's input) has
        // the focus that text needs (`[code-editor-input]`).
        flagLog(
          "yore.codeEditor.inputDebug",
          "code-editor-input",
          "key",
          event.type,
          JSON.stringify(event.key),
          "target",
          target === field
            ? "field"
            : target === canvas
              ? "canvas"
              : target === view
                ? "view"
                : "page",
          "editing",
          editing,
        );
        const sample: DesktopKeySample = {
          kind: event.type === "keydown" ? "down" : "up",
          key: event.key,
          code: event.code,
          // Preserve the native legacy key code carried by the keyboard/IME protocol.
          // oxlint-disable-next-line typescript/no-deprecated
          keyCode: event.keyCode,
          location: event.location,
          repeat: event.type === "keydown" && event.repeat,
          composing: event.isComposing || (host.renderer.editingTarget()?.composing ?? false),
          modifiers: modifiers(event),
        };
        const chord =
          editing && sample.kind === "down"
            ? editorClipboardChord(event.key, sample.modifiers, keyboardPlatform)
            : null;
        // Left to the browser, which follows with its own clipboard event.
        const native = chord !== null;
        if (chord === "copy" || chord === "cut") {
          // The browser fires copy/cut only over a selection; give the field one.
          field.value = "\u200b";
          field.select();
          clipboardChord = true;
        }
        delivering = native ? null : event;
        try {
          const result = input.key(sample);
          flagLog(
            "yore.codeEditor.inputDebug",
            "code-editor-input",
            "routed",
            JSON.stringify(event.key),
            JSON.stringify(result ?? null),
          );
          if (native) return;
          if (result?.nativeDefault === "suppress") event.preventDefault();
          if (result?.propagation === "stop") event.stopPropagation();
          // Tab never leaves the desktop for the browser's chrome.
          if (event.key === "Tab") event.preventDefault();
        } finally {
          delivering = null;
          clipboardChord = false;
          syncEditing(true);
        }
      };
      const clipboardOut = (event: ClipboardEvent) => {
        field.value = "";
        const value = pendingCopy;
        pendingCopy = null;
        event.preventDefault();
        if (value !== null) {
          event.clipboardData?.setData("text/plain", value);
          return;
        }
        // A navigation still shaping can put this chord behind the browser's
        // cut/copy event. Start the OS write in this gesture and provide the
        // selected text after the editor's ordered input catches up.
        const clipboard = browserNavigator.clipboard;
        if (!clipboard?.write || typeof ClipboardItem === "undefined") return;
        const writeClipboard = clipboard.write.bind(clipboard);
        const deferred = host.renderer.deferFocusedEditorClipboard(
          event.type === "cut" ? "cut" : "copy",
          (text) => {
            const data = text.then((value) => new Blob([value], { type: "text/plain" }));
            void data.catch(() => {});
            return writeClipboard([new ClipboardItem({ "text/plain": data })]);
          },
        );
        // Not a plain editor: a rich one, whose write arrives later.
        if (!deferred && host.renderer.hasFocusedRichText()) startRichWrite(writeClipboard);
      };
      listen(field, "copy", clipboardOut);
      listen(field, "cut", clipboardOut);
      listen(view, "keydown", key, { capture: true });
      listen(view, "keyup", key, { capture: true });
      // Text and composition from the field go to the focused editor.
      let composing = false;
      const type = (text: TypedText) => {
        const admitted = admittedText(
          text,
          input.admitsText(),
          host.renderer.editingTarget()?.composing ?? false,
        );
        if (admitted) host.renderer.textInput(admitted);
      };
      const take = () => {
        const value = field.value;
        field.value = "";
        return value;
      };
      listen(field, "compositionstart", () => {
        composing = true;
      });
      listen(field, "compositionupdate", (event: CompositionEvent) => {
        type({
          type: "preedit",
          text: event.data,
          start: event.data.length,
          length: 0,
        });
      });
      listen(field, "compositionend", (event: CompositionEvent) => {
        composing = false;
        take();
        if (event.data) type({ type: "text", text: event.data });
        else type({ type: "preedit", text: "", start: 0, length: 0 });
      });
      listen(field, "input", (event: InputEvent) => {
        if (composing || event.isComposing) return;
        const value = take();
        if (!value) return;
        if (event.inputType === "insertFromPaste")
          host.renderer.textInput({ type: "text", text: value, source: "paste" });
        else type({ type: "text", text: value });
      });
      listen(field, "blur", () => {
        if (composing) host.renderer.textInput({ type: "cancel-composition" });
        composing = false;
        take();
      });
      listen(view, "blur", (event: FocusEvent) => {
        if (event.target !== view) return;
        host.renderer.textInput({ type: "focus", focused: false });
        for (const id of captures) input.cancelPointer(id);
        captures.clear();
        input.blur();
      });
      listen(view, "focus", (event: FocusEvent) => {
        if (event.target === view) host.renderer.textInput({ type: "focus", focused: true });
      });
      resizeRunner = (publish) => {
        input.resize(publish);
      };
      const offGeometry = browser.services.geometry.subscribe(() => {
        applyGeometry(measure());
      });
      canvas.focus({ preventScroll: true });
      return () => {
        resizeRunner = null;
        offGeometry();
        for (const [target, type, listener, options] of listeners.splice(0))
          target.removeEventListener(type, listener, options);
        for (const id of captures)
          try {
            canvas.releasePointerCapture(id);
          } catch {
            // Already released.
          }
        captures.clear();
      };
    };

    // Host callbacks and awaited bitmap creation can detach or lose the context.
    const canCapture = () => canvas.isConnected && !contextLost;
    const capture: DesktopCaptureSource = {
      backend: "browser-skia",
      supportsScale: true,
      supportsResize: true,
      resize(width, height) {
        if (!canCapture()) return false;
        const nextWidth = Math.max(320, Math.min(4096, Math.round(width)));
        const nextHeight = Math.max(240, Math.min(4096, Math.round(height)));
        if (nextWidth * nextHeight > 8 * 1024 * 1024) return false;
        virtualSize = { width: nextWidth, height: nextHeight };
        applyGeometry(measure());
        return true;
      },
      resetDisplay() {
        if (!virtualSize) return;
        virtualSize = null;
        if (canCapture()) applyGeometry(measure());
      },
      available: () => canCapture() && canvas.width > 0,
      onChanged(listener) {
        paintListeners.add(listener);
        return () => paintListeners.delete(listener);
      },
      async snapshot(options) {
        if (!canCapture()) return null;
        const scale = options?.scale === 0.75 || options?.scale === 0.5 ? options.scale : 1;
        const width = Math.max(1, Math.round(canvas.width * scale));
        const height = Math.max(1, Math.round(canvas.height * scale));
        const logicalWidth = geometry.geometry.width;
        const logicalHeight = geometry.geometry.height;
        if (options?.preferPixels) {
          const readback = readCanvasPixels(canvas, width, height);
          if (!canCapture()) return null;
          if (readback)
            return {
              width,
              height,
              logicalWidth,
              logicalHeight,
              pixels: readback.pixels,
              encodePng: () => encodeCanvasPng(readback.canvas),
            };
        }
        // Freeze the presented GPU canvas before any await. A later paint must
        // not change a deferred PNG keyframe after its bitmap was compared.
        const frozen = document.createElement("canvas");
        frozen.width = width;
        frozen.height = height;
        const context = frozen.getContext("2d");
        if (!context) return null;
        context.drawImage(canvas, 0, 0, frozen.width, frozen.height);
        if (typeof createImageBitmap === "function") {
          try {
            const bitmap = await createImageBitmap(frozen);
            if (!canCapture()) {
              bitmap.close();
              return null;
            }
            return {
              width,
              height,
              logicalWidth,
              logicalHeight,
              bitmap,
              encodePng: () => encodeCanvasPng(frozen),
            };
          } catch (error) {
            console.warn("[remote-desktop] Skia bitmap capture unavailable", error);
          }
        }
        const data = context.getImageData(0, 0, width, height).data;
        if (!canCapture()) return null;
        return {
          width,
          height,
          logicalWidth,
          logicalHeight,
          pixels: { width, height, data },
          encodePng: () => encodeCanvasPng(frozen),
        };
      },
    };
    return {
      capture,
      imageDecoder: { decode: decodeDesktopPng },
      host,
      keyboard,
      keyDelivery,
      backgroundAt: (x, y) => skiaDesktopBackgroundAt(host, x, y),
      attach,
      dispose,
    };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Canvas desktop construction failed");
    }
    throw error;
  }
}
