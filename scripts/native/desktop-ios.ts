// The whole Yore desktop on iOS: YoreOS's desktop session (the taskbar, the
// Start menu, the window manager, every app) on the iOS root's full-screen
// surface (shell/platforms/ios-app/presentation.ts), one process, compiled
// ahead of time into the iOS Bun template.
//
// This is a YoreOS host adapter, like the Bun desktop (desktop.ts): it binds
// the host seams the desktop reaches, with the device's own storage under
// the app's container and the bundle's resources. What iOS lacks stays
// unbound, so reaching it fails with the seam's name (a camera, the host's
// folders, YoreNet's peer connections, a remote desktop): the desktop keeps
// running.
//
// A session ends by itself only through the session host: Restart (a
// fault's, or the user's) starts a new desktop session on the same surface,
// Log Off starts one at the Log On panel. There is no launcher process on
// iOS to hand a fresh process to, so a session is torn down in place.

import { mkdirSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { pathToFileURL } from "node:url";
import { yoreFilePanelHost } from "../../sdk/system/dialog/internal/file-picker.ts";
import { bindMeshHost } from "../../sdk/gui/internal/mesh-host.ts";
import { createMeshHost } from "../../sdk/platform/renderer/mesh-host.ts";
import { skiaControlBounds } from "../../sdk/platform/renderer/skia-desktop-queries.ts";
import type { SkiaLayoutProvider } from "../../sdk/platform/renderer/skia-renderer-core.ts";
import {
  bindDesktopWorkerFactories,
  type DesktopWorkerFactories,
} from "../../shell/desktop-worker-factories.ts";
import { bindGeneratedBindingsSource } from "../../sdk/wren/generated-bindings-source.ts";
import { fullGeneratedBindings } from "../../sdk/wren/full-generated-bindings.ts";
import { bindPdfExportHost } from "../../sdk/platform/pdf-export.ts";
import { bindPdfEngine } from "../../sdk/platform/pdf.ts";
import { createPdfiumEngine } from "../../sdk/platform/pdfium/engine.ts";
import { createNativePdfExport } from "../../sdk/platform/native/pdf-export.ts";
import { bindCallingContext } from "../../sdk/system/program/internal/calling.ts";
import { bindProgramDiscInstaller } from "../../sdk/system/program/internal/disc-installer.ts";
import { packageDiscInstaller } from "../../sdk/system/packages/internal/program-disc-installer.ts";
import { bindCompressionHost } from "../../sdk/platform/compression.ts";
import { streamCompressionHost } from "../../sdk/platform/stream-compression.ts";
import { bindWorkerHost } from "../../sdk/platform/worker-host.ts";
import { nativeWorkerHost } from "../../sdk/platform/native/worker-host.ts";
import { createWorkContext } from "../../sdk/platform/native/work-context.ts";
import { bindWasmHost } from "../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../sdk/platform/engine-wasm.ts";
import { bindStorageHost, type StorageHost } from "../../sdk/platform/storage-host.ts";
import { bindStoragePersistence, nativeStoragePersistence } from "../../sdk/system/storage.ts";
import { bindDiskJournalHost } from "../../sdk/platform/disk-journal-host.ts";
import { bindServiceStorageHost } from "../../sdk/platform/service-storage-host.ts";
import { bindIdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import { bindNativeNostrCache } from "../../sdk/platform/nostr-cache-host.ts";
import { disposeNostrSession } from "../../sdk/system/nostr/internal/ensure.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../shell/bundled-wap-catalog.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { defaultLiveWriterRegistry } from "../../sdk/system/files/internal/open-write.ts";
import { identityParticipants } from "../../sdk/system/files/internal/session-participants.ts";
import { bindFileHost } from "../../sdk/platform/files.ts";
import { panelFileHost } from "../../sdk/system/files/internal/panel-file-host.ts";
import { bindPixelEncodingHost } from "../../sdk/platform/pixel-encoding.ts";
import { createNativePixelEncoding } from "../../sdk/platform/native/pixel-encoding.ts";
import { bindImageScalingHost } from "../../sdk/platform/blob.ts";
import { createNativeImageScaling } from "../../sdk/platform/native/image-scaling.ts";
import { bindCanvasImageHost } from "../../sdk/platform/canvas.ts";
import { createNativeCanvasImageHost } from "../../sdk/platform/native/canvas-image-host.ts";
import { bindAudioHost } from "../../sdk/platform/audio-host.ts";
import { bindMidiSynthFactory } from "../../sdk/platform/midi-synth.ts";
import { nativeMidiSynthFactory } from "../../sdk/platform/native/audio/midi-synth.ts";
import { bindSpeechAudio } from "../../sdk/platform/speech.ts";
import { createNativeSpeechAudio } from "../../sdk/platform/native/audio/speech.ts";
import { bindAlertAnnouncer } from "../../sdk/system/dialog/internal/alert-announcer.ts";
import { speechAlertAnnouncer } from "../../shell/talking-alerts.ts";
import { bindAudioMedia } from "../../sdk/platform/media.ts";
import { nativeAudioMedia } from "../../sdk/platform/native/audio/media.ts";
import { bindAudioTasks } from "../../sdk/platform/audio-task.ts";
import { nativeAudioTasks } from "../../sdk/platform/native/audio/tasks.ts";
import { bindAudioAssets } from "../../sdk/platform/audio-assets.ts";
import { nativeAudioAssets } from "../../sdk/platform/native/audio/assets.ts";
import { bindRuntimeBundles } from "../../sdk/platform/vendors/runtime-bundle.ts";
import { restoreAudioPreferences } from "../../sdk/system/audio/internal/volume.ts";
import { bindLifecycleHost } from "../../sdk/platform/lifecycle.ts";
import { bindInputObservers } from "../../sdk/platform/input.ts";
import { isInputShielded } from "../../shell/screensaver-runner.ts";
import { bindNetworkHost } from "../../sdk/platform/network-host.ts";
import { createNativeNetwork } from "../../sdk/platform/native/network.ts";
import { nativePeerConnectionClass } from "../../sdk/platform/native/rtc/peer-connection.ts";
import { bindPeerConnectionProvider } from "../../sdk/platform/webrtc-host.ts";
import { bindFontsReady } from "../../sdk/platform/fonts.ts";
import { bindClipboardHost } from "../../sdk/platform/clipboard.ts";
import { nativeClipboardHost } from "../../sdk/platform/native/clipboard.ts";
import { bindDisplayHost } from "../../sdk/platform/display.ts";
import { bindPreferences } from "../../sdk/platform/preferences.ts";
import { bindMobileHost, isPhoneClass } from "../../sdk/platform/mobile.ts";
import { bindSessionHost, type SessionAction } from "../../sdk/platform/session.ts";
import type { NativeAudioOutput } from "../../sdk/platform/native/audio/output.ts";
import type { createNativeSkiaFromBindings } from "../../sdk/platform/native/skia/objects.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../../shell/platforms/desktop-presentation.ts";
import { desktopHostServices } from "../../shell/desktop-host-services.ts";
import { DESKTOP_BACKGROUND_SERVICES } from "../../shell/background-services.ts";
import { DESKTOP_BOOT_SERVICES } from "../../shell/boot-services-full.ts";
import { bindWebEngines } from "../../shell/platforms/engines/all.ts";
import {
  presentIosSurface,
  type IosSurfaceSession,
} from "../../shell/platforms/ios-app/presentation.ts";
import type { AssetReader } from "../../shell/platforms/macos-app/window.ts";
import { createDesktopSession } from "./desktop-composition.ts";
import { nativeFaultHost } from "./faults.ts";
import { createNativeDiskJournal } from "./disk-journal.ts";
import { nativeDiskCapacity } from "./disk-capacity.ts";
import { NativeNdkCache } from "./ndk-cache.ts";
import { createNativeIdentity, createNativeServiceStorage } from "./profile-records.ts";
import { checkoutAssets } from "./checkout-assets.ts";

type NativeSkia = ReturnType<typeof createNativeSkiaFromBindings>;

/** What the iOS executable gives the desktop: its native host (Skia, SDL,
 *  Yoga linked into it), its resources, its storage and its workers. */
export interface IosDesktopHost {
  native(): NativeSkia & { dispose(): void };
  readonly layout: SkiaLayoutProvider;
  readonly assets: AssetReader;
  /** The bundle's resource folder (laid out like the checkout). */
  readonly resources: string;
  /** The desktop's profile folder, in the app's container. */
  readonly profile: string;
  /** The profile's preferences store. */
  storage(profile: string): StorageHost & { dispose(): void };
  /** The sound output (the executable's SDL), paced while it plays. */
  audio(): { readonly output: NativeAudioOutput; dispose(): void };
  /** The desktop's workers, compiled into the executable. */
  readonly workers: DesktopWorkerFactories;
  /** Log On as this user (a launch argument); the panel shows without it. */
  readonly user?: string;
}

export async function runIosDesktop(host: IosDesktopHost): Promise<void> {
  mkdirSync(host.profile, { recursive: true, mode: 0o700 });
  const cleanups: Array<() => void | Promise<void>> = [];
  const push = (release: () => void | Promise<void>) => {
    cleanups.push(release);
  };
  try {
    const storage = host.storage(host.profile);
    push(() => {
      storage.dispose();
    });
    push(bindStorageHost(storage));
    push(bindStoragePersistence(nativeStoragePersistence));
    push(bindWorkerHost(nativeWorkerHost));
    push(bindMeshHost(createMeshHost));
    push(bindDesktopWorkerFactories(host.workers));
    // Bun's WebAssembly: compiled ahead of time where the build embedded
    // it, interpreted where a program loads it at run time (iOS has no JIT).
    push(bindWasmHost(engineWasmHost));
    push(bindCompressionHost(streamCompressionHost));
    // PDFium in a worker, as on every host.
    const pdf = createPdfiumEngine();
    push(() => pdf.dispose());
    push(bindPdfEngine(pdf.engine));
    push(bindGeneratedBindingsSource(fullGeneratedBindings));
    push(bindProgramDiscInstaller(packageDiscInstaller));
    push(bindDiskJournalHost(createNativeDiskJournal(host.profile)));
    const serviceStorage = createNativeServiceStorage(host.profile);
    push(() => serviceStorage.dispose());
    push(bindServiceStorageHost(serviceStorage));
    const nostrCache = new NativeNdkCache(host.profile);
    push(() => {
      nostrCache.close();
    });
    push(bindNativeNostrCache(nostrCache));
    push(disposeNostrSession);
    const identity = createNativeIdentity(host.profile);
    push(() => {
      identity.dispose();
    });
    push(bindIdentityPersistence(identity));
    const assets = checkoutAssets(host.resources, fetch, host.profile);
    const files = createNativeVfs({
      rootDirectory: host.profile,
      catalog: APP_TABLE,
      bundledWaps: SHIPPED_WRAP_PROJECTS,
      readBundledBody: async (url) => new TextDecoder().decode(await assets.read(url)),
      participants: identityParticipants,
      storageEstimate: () => nativeDiskCapacity(host.profile),
      liveWriters: defaultLiveWriterRegistry(),
    });
    push(() => files.dispose());
    await files.init();
    const vfs = applicationVfs(files);
    push(bindCallingContext(createWorkContext()));
    push(
      bindFileSystem({
        ...vfs,
        invalidate: files.invalidate,
        mount: files.mount,
        sightOf: files.sightOf,
      }),
    );

    const audio = host.audio();
    push(() => {
      audio.dispose();
    });
    push(bindAudioHost(audio.output));
    push(bindMidiSynthFactory(nativeMidiSynthFactory));
    push(bindSpeechAudio(() => createNativeSpeechAudio(audio.output)));
    push(bindAlertAnnouncer(speechAlertAnnouncer));
    push(bindAudioMedia(nativeAudioMedia(audio.output, assets)));
    const resourceUrl = pathToFileURL(host.resources.replace(/\/*$/, "/")).href;
    const audioTasks = nativeAudioTasks(audio.output, resourceUrl);
    push(() => audioTasks.dispose());
    push(bindAudioTasks(audioTasks.create));
    const bundleReader = nativeAudioAssets(resourceUrl);
    push(bindAudioAssets(bundleReader));
    const runtimeBundles = new Map<string, Promise<void>>();
    push(
      bindRuntimeBundles((url) => {
        let pending = runtimeBundles.get(url);
        if (!pending) {
          pending = bundleReader(url).then((bytes) => {
            // Execute a bundle with only window supplied, as the Bun desktop
            // does; built at run time, so iOS interprets it.
            // oxlint-disable-next-line typescript/no-implied-eval
            new Function(
              "window",
              "process",
              "require",
              "module",
              "exports",
              new TextDecoder().decode(bytes),
            ).call(globalThis, globalThis);
          });
          runtimeBundles.set(url, pending);
        }
        return pending;
      }),
    );
    restoreAudioPreferences();
    // YoreNet's peer connections: libdatachannel, linked into the template
    // with the rest of the natives (build-natives.sh). A template without it
    // leaves YoreNet unavailable, and says so.
    let peerConnection: typeof RTCPeerConnection | null = null;
    try {
      peerConnection = nativePeerConnectionClass(process.execPath);
    } catch (error) {
      console.warn(
        `[native-rtc] YoreNet is unavailable: this template has no WebRTC (${error instanceof Error ? error.message : String(error)}); relink it with scripts/native/bun-ios/build-natives.sh`,
      );
    }
    push(bindPeerConnectionProvider(() => peerConnection));
    push(
      bindNetworkHost(
        createNativeNetwork(
          () =>
            Object.values(networkInterfaces()).some((addresses) =>
              addresses?.some((address) => !address.internal),
            ),
          peerConnection,
        ),
      ),
    );

    // The touch screen: decided once, by the first window that asks. A
    // phone gets the phone layout, an iPad the desktop's.
    let screen: { width: number; height: number } | null = null;
    let phone: boolean | null = null;
    push(
      bindMobileHost({
        coarsePointer: () => true,
        initializeShell() {
          if (phone !== null) return phone;
          if (!screen)
            throw new Error("The desktop asked for its layout before its screen was read");
          phone = isPhoneClass(true, Math.min(screen.width, screen.height));
          return phone;
        },
      }),
    );

    const native = host.native();
    push(() => {
      native.dispose();
    });
    push(bindFileHost(panelFileHost));
    push(bindPixelEncodingHost(createNativePixelEncoding(native.kit)));
    push(bindImageScalingHost(createNativeImageScaling(native.kit)));
    push(bindCanvasImageHost(createNativeCanvasImageHost(native.kit)));

    // Images read as the Bun desktop's do: a data: URL's own bytes, a remote
    // image, a file in the bundle's resources. The executable's reader keeps
    // the synchronous read and its SVG raster thread.
    const images: AssetReader = async (path) => {
      const bytes = await assets.read(path);
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
    };
    if (host.assets.now) images.now = host.assets.now;
    if (host.assets.rasterizeSvg) images.rasterizeSvg = host.assets.rasterizeSvg;

    // The next session's boot: Log Off starts one at the Log On panel.
    let next: { readonly loggedOut: boolean } = { loggedOut: false };
    await presentIosSurface(
      native,
      host.layout,
      images,
      {
        set(size) {
          screen = { width: size.width, height: size.height };
        },
      },
      async (surface): Promise<IosSurfaceSession> => {
        const releases: Array<() => void | Promise<void>> = [];
        const ended = new AbortController();
        const release = async () => {
          const failures: unknown[] = [];
          for (const stop of releases.splice(0).reverse())
            try {
              await stop();
            } catch (error) {
              failures.push(error);
            }
          if (failures.length)
            throw new AggregateError(failures, "iOS desktop session cleanup failed");
        };
        try {
          releases.push(bindPreferences(surface.preferences));
          releases.push(
            bindPdfExportHost(createNativePdfExport({ kit: native.kit, text: surface.text })),
          );
          releases.push(
            bindLifecycleHost({
              onUnhandledRejection(callback) {
                process.on("unhandledRejection", callback);
                return () => {
                  process.off("unhandledRejection", callback);
                };
              },
              onPageHide: (callback) => surface.onSuspend(callback),
              isPageHidden: () => surface.visibility.hidden(),
              onVisibilityChange: (callback) => surface.visibility.onChange(callback),
            }),
          );
          // The touches, pointer, wheel and keys, for the idle timer, awareness
          // and the screensaver (#2914), as the Bun desktop reports SDL's.
          releases.push(
            bindInputObservers({
              onInput: surface.onInput,
              // No app surface takes the input for itself on iOS yet.
              isAppInputCaptured: () => false,
            }),
          );
          releases.push(
            bindFontsReady(() => surface.environment.services.fonts.ready(["ui", "mono"])),
          );
          releases.push(bindClipboardHost(nativeClipboardHost(() => surface.peer)));
          releases.push(
            bindDisplayHost({
              onWindowResize: (callback) =>
                surface.environment.services.geometry.subscribe(callback),
              controlBounds: (id) => skiaControlBounds(surface.desktop, id),
            }),
          );
          const endSession = (action: SessionAction): Promise<void> => {
            if (action === "reset")
              return Promise.reject(
                new Error("Resetting the profile is unavailable on the iOS desktop"),
              );
            next = { loggedOut: action === "logoff" };
            ended.abort();
            surface.restart();
            return Promise.resolve();
          };
          releases.push(bindSessionHost({ endSession }));
          const session = await createDesktopSession({
            bootServices: DESKTOP_BOOT_SERVICES,
            backgroundServices: DESKTOP_BACKGROUND_SERVICES,
            services: desktopHostServices(),
            bundledWaps: SHIPPED_WRAP_PROJECTS,
            bindEngines: bindWebEngines,
            environment: surface.environment,
            vfs,
            platform: {
              isApple: true,
              portableLinkBase: "https://yore.computer/",
              filePanels: yoreFilePanelHost,
              faults: nativeFaultHost(() => {
                endSession("restart").catch((error: unknown) => {
                  console.error("[ios-desktop] restart after a crash failed:", error);
                });
              }),
              // An iOS launch carries no invite link yet.
              launchLink: () => null,
              desktop: PLAIN_DESKTOP_PRESENTATION,
            },
            onSuspend: (callback) => surface.onSuspend(callback),
          });
          releases.push(() => session.dispose());
          const boot = next;
          next = { loggedOut: false };
          return {
            windows: session.owner.windows,
            signal: ended.signal,
            start: () =>
              session.boot({
                user: boot.loggedOut ? undefined : host.user,
                loggedOut: boot.loggedOut,
                signal: ended.signal,
              }),
            // The desktop itself is the session's window.
            hasWindow: () => true,
            // The tap that wakes the screensaver is not the desktop's.
            inputShielded: isInputShielded,
            requestQuit: () => {
              ended.abort();
              return Promise.resolve();
            },
            dispose: release,
          };
        } catch (error) {
          try {
            await release();
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], "iOS desktop session failed to start");
          }
          throw error;
        }
      },
    );
  } finally {
    const failures: unknown[] = [];
    for (const release of cleanups.splice(0).reverse())
      try {
        await release();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length) console.error("[ios-desktop] teardown failed", failures);
  }
}
