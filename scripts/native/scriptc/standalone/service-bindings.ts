// Which optional bindings a packaged app gets: each row names a module whose
// presence in the app's own import graph needs a binding, and the binding
// (a module under shell/platforms/macos-app/services/ whose default export
// is a `SingleAppBinding`). The build reads the app's graph from its
// manifest (a Wrench package's from the generated host adapters its
// program reaches, and its run time), keeps the rows it reaches and emits a
// main.ts that imports just those bindings (build-app.ts); the session
// gives them to the app's runtime (shell/platforms/macos-app/runtime.ts).
//
// The rows are what the YoreOS desktop's composition (createDesktopRuntime
// and its host services) gives every app, that an app's code can reach:
//
// | Desktop                         | Standalone app                        |
// |---------------------------------|---------------------------------------|
// | installLinkOpener               | link-opener (a Link, a styled link)   |
// | clipboard (its host adapters)   | clipboard (the Mac's, via its window) |
// | externalFiles host service      | external-files (the dropped paths)    |
// | dockFloat host service          | dock-float (a tool window)            |
// | beginSpeechSession,             | speech (a voice plays through the     |
// |   bindSpeechAudio               |   sound output)                       |
// | bindAudioHost (SDL output)      | sound (the bundle's SDL, paced)       |
// | beginAudioMediaSession,         | audio-media                           |
// |   bindAudioMedia                |                                       |
// | bindAudioTasks                  | audio-tasks (tasks compiled into the  |
// |                                 |   app's audio graph worker)           |
// | bindMidiSynthFactory            | midi-synth (FluidSynth in the app's    |
// |                                 |   audio graph worker)                 |
// | bindAudioAssets                 | audio-assets (the bundle's resources) |
// | bindRuntimeBundles              | runtime-bundles                       |
// | beginMagicSnifferSession        | magic                                 |
// | beginFileExports                | file-exports                          |
// | the `previews` host service     | letter-cards (Calendar's and Atlas's; |
// |                                 |   Bun builds only)                    |
// | the version store of its own    | file-versions (the user's files, in a |
// |   disk                          |   store all apps share; Bun only)     |
// | bindFileHost                    | file-host (the host's Open panel)     |
// | bindWorkerHost (its adapters)   | workers (Bun's, by the compiled URL)  |
// | bindPdfEngine (PDFium)          | pdf (PDFium in a worker; Bun builds   |
// |                                 |   only)                               |
// | bindPdfExportHost (jsPDF)       | pdf-export (pages the app's own Skia  |
// |                                 |   draws; Bun builds only)             |
// | synthesisWorkers (its factories)| speech-synthesis                      |
// | bindProgramDiscInstaller        | disc-installer (a package with Setup) |
// | bindEditorWorkerFactories       | editor-workers (its run directions    |
// |                                 |   come with every package's launcher) |
// | bindGeneratedBindingsSource,    | wren (a TypeScript app that runs      |
// |   wrenWorkers                   |   scripts; Bun builds only)           |
// | sessions host service (engines, | web-engine: Linux only (WebKit). The  |
// |   web content)                  |   runtime's own sessions say "… is    |
// |                                 |   not available in a standalone app"  |
// | bindMeshHost (a MeshView)       | mesh (drawn in a worker; Bun builds   |
// |                                 |   only)                               |
// | bindQuickLaunch (the taskbar)   | quick-launch: Linux only, where the   |
// |                                 |   desktop's pins are files it shares  |
// | bindPortableLinkBase            | always bound by the session           |
// | beginExternalDropImports        | none: external-files copies nothing   |
// |                                 |   into the desktop's records          |
//
// Only value imports count: a module named only in an `import type` is
// erased, so it needs no binding.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";
import { WEB_FONT_SHEET } from "../../../../sdk/platform/renderer/dom/web-assets.ts";
import { librarySourcePaths } from "../../../../sdk/wren/language/library.ts";
import { repository } from "./build.ts";
import { valueGraph } from "./module-urls.ts";

export interface ServiceBinding {
  /** A repo-relative module path (a trailing `*`: any module under it)
   *  whose presence in the app's graph needs `binding`. */
  readonly service: string;
  /** The repo-relative module whose default export is the binding. */
  readonly binding: string;
  /** Only a Bun build carries it: the binding needs what only Bun gives a
   *  packaged app (the bundle's native library through FFI, or the engine's
   *  own WebAssembly in a worker). A ScriptC build leaves it out, so its
   *  graph does not grow by code it could never run. */
  readonly bunOnly?: true;
  /** Only a TypeScript app gets it: a Wrench package has its own. */
  readonly typescriptOnly?: true;
  /** Only the Linux build has it: something of Yore's own desktop, which an
   *  app shares with it there. */
  readonly linuxOnly?: true;
  /** Every build but the Linux one has it, which has something else there. */
  readonly notOnLinux?: true;
  /** Files the binding reads by a path that no source names
   *  (repo-relative). */
  readonly assets?: () => readonly string[];
}

/** The rows a package of `kind` built by Bun or by ScriptC is given. */
export function packageRows(
  rows: readonly ServiceBinding[],
  {
    kind,
    bun,
    linux = false,
  }: { readonly kind: "manifest" | "wap"; readonly bun: boolean; readonly linux?: boolean },
): ServiceBinding[] {
  return rows.filter(
    (row) =>
      (bun || !row.bunOnly) &&
      (linux ? !row.notOnLinux : !row.linuxOnly) &&
      (kind !== "wap" || !row.typescriptOnly),
  );
}

const SERVICES = "shell/platforms/macos-app/services";

/** What the Wren library is made of (sdk/wren/language/library.ts); a class
 *  without a page has none here either. */
function wrenLibraryFiles(): string[] {
  const { core, coreTypes, stdlib, docs } = librarySourcePaths();
  return [
    "vendor/wren/wren.wasm",
    core.c,
    core.wren,
    ...core.optional,
    coreTypes,
    ...stdlib,
    ...[...docs.values()].filter((page) => existsSync(resolve(repository, page))),
  ];
}

/** The fonts of a YoreNet page, which its style sheet names
 *  (sdk/platform/native/web-document-host.ts). */
function webDocumentFonts(): string[] {
  const css = readFileSync(resolve(repository, WEB_FONT_SHEET), "utf8");
  return [
    WEB_FONT_SHEET,
    ...new Set([...css.matchAll(/fonts\/[\w-]+\.(?:woff2|ttf)/g)].map(([file]) => file)),
  ];
}

/** An app's engine: WebAssembly, and on Linux the real one, in a process of
 *  its own. */
const engine = (name: string): ServiceBinding[] => [
  {
    service: `sdk/lib/${name}.ts`,
    binding: `shell/platforms/engines/${name}.ts`,
    notOnLinux: true,
  },
  {
    service: `sdk/lib/${name}.ts`,
    binding: `shell/platforms/linux-app/services/${name}.ts`,
    linuxOnly: true,
  },
];

export const SERVICE_BINDINGS: readonly ServiceBinding[] = [
  // The sound output first: the bindings after it play through it. Anything
  // that plays reaches it: the audio mechanism, a media player, an audio
  // task, speech.
  { service: "sdk/platform/audio.ts", binding: `${SERVICES}/sound.ts` },
  { service: "sdk/platform/audio-host.ts", binding: `${SERVICES}/sound.ts` },
  { service: "sdk/platform/media.ts", binding: `${SERVICES}/sound.ts` },
  { service: "sdk/platform/audio-task.ts", binding: `${SERVICES}/sound.ts` },
  { service: "sdk/platform/speech.ts", binding: `${SERVICES}/sound.ts` },
  { service: "sdk/system/speech.ts", binding: `${SERVICES}/sound.ts` },
  { service: "sdk/system/speech/internal/lifetime.ts", binding: `${SERVICES}/sound.ts` },
  // The modules that make links: the Link widget, a styled run's
  // `link(href)`, Markdown's links and a web page's. The opener itself is read by the
  // presenting host's link service, not imported by the app.
  { service: "sdk/platform/link-opener.ts", binding: `${SERVICES}/link-opener.ts` },
  { service: "sdk/gui/internal/widgets/link.ts", binding: `${SERVICES}/link-opener.ts` },
  { service: "sdk/gui/styled-text.ts", binding: `${SERVICES}/link-opener.ts` },
  { service: "sdk/gui/internal/markdown-runs.ts", binding: `${SERVICES}/link-opener.ts` },
  { service: "sdk/gui/internal/widgets/web-view.ts", binding: `${SERVICES}/link-opener.ts` },
  { service: "sdk/platform/clipboard.ts", binding: `${SERVICES}/clipboard.ts` },
  // The toolkit's file-drop targets read the externalFiles host service.
  { service: "sdk/gui/internal/drag-drop.ts", binding: `${SERVICES}/external-files.ts` },
  { service: "sdk/gui/internal/widgets/dock-layout.ts", binding: `${SERVICES}/dock-float.ts` },
  { service: "sdk/platform/speech.ts", binding: `${SERVICES}/speech.ts` },
  { service: "sdk/system/speech.ts", binding: `${SERVICES}/speech.ts` },
  { service: "sdk/system/speech/internal/lifetime.ts", binding: `${SERVICES}/speech.ts` },
  { service: "sdk/platform/media.ts", binding: `${SERVICES}/audio-media.ts` },
  // A film's pictures, and its sound; and what an AudioPlayer plays.
  ...["video-player", "audio-player"].flatMap((player): ServiceBinding[] =>
    [
      `${SERVICES}/sound.ts`,
      `${SERVICES}/audio-media.ts`,
      ...(player === "video-player" ? ["shell/platforms/linux-app/services/video.ts"] : []),
    ].map((binding) => ({
      service: `sdk/gui/internal/widgets/${player}.ts`,
      binding,
      linuxOnly: true,
    })),
  ),
  { service: "sdk/platform/audio-task.ts", binding: `${SERVICES}/audio-tasks.ts` },
  { service: "sdk/platform/audio-assets.ts", binding: `${SERVICES}/audio-assets.ts` },
  // The MIDI synthesizer plays in an audio task of its own.
  { service: "sdk/platform/midi-synth.ts", binding: `${SERVICES}/audio-tasks.ts` },
  {
    service: "sdk/platform/midi-synth.ts",
    binding: `${SERVICES}/midi-synth.ts`,
    // What `soundFontUrl()` names.
    assets: () => ["soundfonts/GeneralUser-GS.sf3"],
  },
  {
    service: "sdk/platform/vendors/runtime-bundle.ts",
    binding: `${SERVICES}/runtime-bundles.ts`,
  },
  { service: "sdk/system/files/internal/magic.ts", binding: `${SERVICES}/magic.ts` },
  // Yore's own picker, which the Linux root gives every dialog, shows files.
  {
    service: "sdk/system/dialog/internal/file-picker.ts",
    binding: `${SERVICES}/magic.ts`,
    linuxOnly: true,
  },
  {
    service: "sdk/system/files/internal/file-transfer.ts",
    binding: `${SERVICES}/file-exports.ts`,
  },
  { service: "sdk/platform/files.ts", binding: `${SERVICES}/file-host.ts` },
  // Any app with files keeps their versions; the content of a large one is cut
  // into chunks in a worker.
  { service: "sdk/system/files.ts", binding: `${SERVICES}/workers.ts`, bunOnly: true },
  { service: "sdk/system/files.ts", binding: `${SERVICES}/file-versions.ts`, bunOnly: true },
  {
    service: "sdk/system/files/history.ts",
    binding: `${SERVICES}/file-versions.ts`,
    bunOnly: true,
  },
  // A Wrench program's `Preview`.
  {
    service: "sdk/wren/generated/gui/content/host.ts",
    binding: `${SERVICES}/letter-cards.ts`,
    bunOnly: true,
  },
  // The synced folders, which `yore-netd` keeps in step.
  {
    service: "sdk/system/sync/internal/status.ts",
    binding: "shell/platforms/linux-app/services/sync.ts",
    linuxOnly: true,
  },
  // A MeshView's solids, drawn in a worker.
  {
    service: "sdk/gui/internal/mesh-host.ts",
    binding: `${SERVICES}/mesh.ts`,
    bunOnly: true,
  },
  // The user's web site and what else neighbors are served, by `yore-netd`.
  {
    service: "sdk/system/web/config.ts",
    binding: "shell/platforms/linux-app/services/sharing.ts",
    linuxOnly: true,
  },
  // Long files, copied by the system (or their server) a piece at a time where
  // it shows how far they are.
  ...[`${SERVICES}/workers.ts`, "shell/platforms/linux-app/services/copy-range.ts"].map(
    (binding): ServiceBinding => ({
      service: "shell/file-manager/file-operations.ts",
      binding,
      linuxOnly: true,
    }),
  ),
  // The taskbar's pins, which the icon menu (Filer's) changes.
  {
    service: "shell/taskbar/quick-launch.ts",
    binding: "shell/platforms/linux-app/services/quick-launch.ts",
    linuxOnly: true,
  },
  // The desktop plays the savers, whichever app sets them up.
  {
    service: "sdk/system/screensaver/internal/policy.ts",
    binding: "shell/platforms/linux-app/services/screensaver.ts",
    linuxOnly: true,
  },
  // What updates wait, and the service that installs them.
  {
    service: "sdk/platform/system-updates.ts",
    binding: "shell/platforms/linux-app/services/updates.ts",
    linuxOnly: true,
  },
  // Software of the system's that an app stands on, installed when it is wanted.
  {
    service: "sdk/platform/optional-packages.ts",
    binding: "shell/platforms/linux-app/services/optional-packages.ts",
    linuxOnly: true,
  },
  {
    service: "sdk/platform/system-clock.ts",
    binding: "shell/platforms/linux-app/services/system-clock.ts",
    linuxOnly: true,
  },
  {
    service: "sdk/platform/computer-users.ts",
    binding: "shell/platforms/linux-app/services/computer-users.ts",
    linuxOnly: true,
  },
  {
    service: "sdk/platform/system-locale.ts",
    binding: "shell/platforms/linux-app/services/system-locale.ts",
    linuxOnly: true,
  },
  {
    service: "sdk/platform/battery.ts",
    binding: "shell/platforms/linux-app/services/battery.ts",
    linuxOnly: true,
  },
  // The desktop shows every program's notifications, and remembers them.
  {
    service: "sdk/platform/notices.ts",
    binding: "shell/platforms/linux-app/services/notices.ts",
    linuxOnly: true,
  },
  // The desktop knows who keeps the screen on.
  {
    service: "sdk/platform/screen-holders.ts",
    binding: "shell/platforms/linux-app/services/screen-holders.ts",
    linuxOnly: true,
  },
  // A film keeps the screen on.
  {
    service: "sdk/platform/screen-awake.ts",
    binding: "shell/platforms/linux-app/services/screen-awake.ts",
    linuxOnly: true,
  },
  {
    service: "sdk/platform/camera.ts",
    binding: "shell/platforms/linux-app/services/camera.ts",
    linuxOnly: true,
  },
  // What the portal remembers of other programs, for the panel that lists it.
  {
    service: "sdk/platform/portal-permissions.ts",
    binding: "shell/platforms/linux-app/services/portal-permissions.ts",
    linuxOnly: true,
  },
  // The passwords other programs keep, for the panel that shows them.
  {
    service: "sdk/platform/secrets.ts",
    binding: "shell/platforms/linux-app/services/secrets.ts",
    linuxOnly: true,
  },
  // Packages that are files of their own (Butler's models), in a folder.
  {
    service: "sdk/system/packages/internal/file-store.ts",
    binding: "shell/platforms/linux-app/services/package-files.ts",
    linuxOnly: true,
  },
  // The language models a program of its own runs, and Ollama's.
  {
    service: "sdk/platform/language-models.ts",
    binding: "shell/platforms/linux-app/services/language-models.ts",
    linuxOnly: true,
  },
  // The computers yore-netd finds, and what they offer.
  {
    service: "sdk/platform/computers.ts",
    binding: "shell/platforms/linux-app/services/computers.ts",
    linuxOnly: true,
  },
  // Who sees and uses the desktop from afar, which yore-netd serves.
  {
    service: "sdk/system/remote-desktop/internal/transport.ts",
    binding: "shell/platforms/linux-app/services/remote-desktop.ts",
    linuxOnly: true,
  },
  // Yore's file server gives the shared folders to other computers.
  {
    service: "sdk/platform/folder-sharing.ts",
    binding: "shell/platforms/linux-app/services/folder-sharing.ts",
    linuxOnly: true,
  },
  // The system's QEMU runs the machines.
  {
    service: "sdk/platform/machine-host.ts",
    binding: "shell/platforms/linux-app/services/machines.ts",
    linuxOnly: true,
  },
  // Brings what a browser's profile archive holds.
  {
    service: "sdk/system/profile-migration.ts",
    binding: "shell/platforms/linux-app/services/profile-migration.ts",
    linuxOnly: true,
  },
  // A player other programs and the play keys can steer.
  {
    service: "sdk/platform/now-playing.ts",
    binding: "shell/platforms/linux-app/services/now-playing.ts",
    linuxOnly: true,
  },
  // Surf's pages, and any app's WebView.
  {
    service: "sdk/gui/internal/widgets/engine-surface.ts",
    binding: "shell/platforms/linux-app/services/web-engine.ts",
    linuxOnly: true,
    assets: webDocumentFonts,
  },
  {
    service: "sdk/gui/internal/widgets/web-view.ts",
    binding: "shell/platforms/linux-app/services/web-engine.ts",
    linuxOnly: true,
    assets: webDocumentFonts,
  },
  // The services that start a module worker of their own (a disc's verify
  // hash, AppleTalk, the PDF engine, …) do it through workerHost().
  { service: "sdk/platform/worker-host.ts", binding: `${SERVICES}/workers.ts` },
  // The PDF engine's seam: PdfPages opens documents with it, and file
  // thumbnails draw a PDF's first page. PDFium runs in a worker workerHost()
  // starts, on the engine's own WebAssembly, which only a Bun build has: an
  // app that reaches the seam needs the workers binding too.
  { service: "sdk/platform/pdf.ts", binding: `${SERVICES}/workers.ts`, bunOnly: true },
  { service: "sdk/platform/pdf.ts", binding: `${SERVICES}/pdf.ts`, bunOnly: true },
  // Export to PDF.
  {
    service: "sdk/platform/pdf-export.ts",
    binding: `${SERVICES}/pdf-export.ts`,
    bunOnly: true,
  },
  // Another desktop's pictures.
  {
    service: "sdk/platform/desktop-image.ts",
    binding: `${SERVICES}/desktop-image.ts`,
    bunOnly: true,
  },
  // Files' icons show their content, drawn by the native library in a worker.
  { service: "sdk/platform/thumbnails.ts", binding: `${SERVICES}/workers.ts`, bunOnly: true },
  { service: "sdk/platform/thumbnails.ts", binding: `${SERVICES}/thumbnails.ts`, bunOnly: true },
  // So do those in the picker the Linux root gives every dialog.
  ...["workers", "pdf", "thumbnails"].map(
    (name): ServiceBinding => ({
      service: "sdk/system/dialog/internal/file-picker.ts",
      binding: `${SERVICES}/${name}.ts`,
      linuxOnly: true,
    }),
  ),
  ...engine("retro"),
  ...engine("doom"),
  ...engine("wasm4"),
  ...engine("flash"),
  ...engine("milkdrop"),
  // The voices render in the speech synthesis worker.
  {
    service: "sdk/system/speech/internal/synthesis.ts",
    binding: `${SERVICES}/speech-synthesis.ts`,
  },
  // Any editor: a rich text document, a code editor's colouring and Find.
  {
    service: "sdk/gui/internal/editor-worker-factories.ts",
    binding: `${SERVICES}/editor-workers.ts`,
    bunOnly: true,
  },
  // An app that runs a script, or has a Wren editor. The editors' library
  // reads the core's own source and the authored pages.
  {
    service: "sdk/wren/generated-bindings-source.ts",
    binding: `${SERVICES}/wren.ts`,
    bunOnly: true,
    typescriptOnly: true,
    assets: wrenLibraryFiles,
  },
  // A program installs disc packages through Setup, so a package binds the
  // installer when it carries Setup (build-app.ts `companionApps`); one
  // without it leaves Program.disc unavailable, saying so.
  { service: "apps/installer/manifest.ts", binding: `${SERVICES}/disc-installer.ts` },
];

/** Whether `row` names `file`. */
function names(row: ServiceBinding, file: string): boolean {
  return row.service.endsWith("*")
    ? file.startsWith(row.service.slice(0, -1))
    : file === row.service;
}

/** What `reachedFiles` has read, by its entries. */
const readGraphs = new Map<string, readonly string[]>();

/** The files `entries` reach through value imports. A build asks for the same
 *  app's several times (its package, its main.ts, what it carries), and the
 *  repository does not change meanwhile: each graph is read once. */
function reachedFiles(entries: readonly string[]): readonly string[] {
  const key = entries.join("\n");
  const known = readGraphs.get(key);
  if (known) return known;
  const { files, failures } = valueGraph(entries, repository);
  if (failures.length)
    throw new Error(`Cannot read ${entries.join(", ")}'s import graph:\n${failures.join("\n")}`);
  readGraphs.set(key, files);
  return files;
}

/** The rows of `table` whose service the app reaches through value imports
 *  from `entries` (repo-relative paths: a native app's manifest; a Wrench
 *  package's carried host adapters and its run time): one row per binding,
 *  the first that matched, in table order. A graph that cannot be read
 *  (a computed import, a missing file) throws, since it could hide a
 *  service the app needs. */
export function reachedBindings(
  entries: string | readonly string[],
  table: readonly ServiceBinding[],
): Promise<ServiceBinding[]> {
  const from = typeof entries === "string" ? [entries] : [...entries];
  return Promise.resolve().then(() => {
    if (!from.length) throw new Error("No entry to read an import graph from");
    const files = reachedFiles(from);
    const reached: ServiceBinding[] = [];
    const bindings = new Set<string>();
    for (const row of table) {
      if (bindings.has(row.binding) || !files.some((file) => names(row, file))) continue;
      bindings.add(row.binding);
      reached.push(row);
    }
    return reached;
  });
}

/** The bindings `rows` name, loaded (what an emitted main.ts imports). */
export async function loadBindings(rows: readonly ServiceBinding[]): Promise<SingleAppBinding[]> {
  const loaded: SingleAppBinding[] = [];
  for (const binding of new Set(rows.map((row) => row.binding))) {
    const module = (await import(pathToFileURL(resolve(repository, binding)).href)) as {
      default: SingleAppBinding;
    };
    loaded.push(module.default);
  }
  return loaded;
}

/** The bindings app `id` is given, loaded: for tests that present a
 *  package without building it. */
export async function appBindings(id: string): Promise<SingleAppBinding[]> {
  return loadBindings(await reachedBindings(`apps/${id}/manifest.ts`, SERVICE_BINDINGS));
}
