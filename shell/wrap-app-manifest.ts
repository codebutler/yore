import { itemAt } from "../sdk/std/array.ts";
// An installed Wrap's YAML is its complete app manifest. This builder adds
// only the runtime hooks that cannot be represented as YAML values.
import { appPath, type AppManifest } from "../sdk/system/apps.ts";
import { startWindow } from "../sdk/system/apps/internal/start-window.ts";
import { madeAppRegistryFields } from "../sdk/system/scripting/internal/droplet-manifest.ts";
import { defaultRunTarget, type ProjectDoc } from "../sdk/wren/runtime/project-model.ts";
import type * as MadeApp from "../sdk/wren/runtime/made-app.ts";
import type { AdmitProgram, CarriedProject } from "../sdk/wren/runtime/made-app.ts";

type MadeKind = "app" | "wallpaper" | "saver";

function madeKind(id: string, kind: string): MadeKind {
  if (kind === "app" || kind === "wallpaper" || kind === "saver") return kind;
  throw new Error(`${id}: an installed Wrap must be an app, wallpaper or saver, not ${kind}`);
}

function folderOf(id: string): string {
  const path = appPath(id);
  return path ? path.slice(0, path.lastIndexOf("/")) || "/" : "/Apps";
}

function installedApp(
  id: string,
  path: string,
  manifest: Omit<AppManifest, "module">,
  carried?: CarriedProject,
  shipped = false,
  admit?: AdmitProgram,
): AppManifest {
  const kind = madeKind(id, manifest.kind);
  const verbNames = Object.keys(manifest.verbs ?? {});
  // A saver from the user's files is asked about before it covers the screen.
  const ahead = kind === "saver" && !shipped && admit !== undefined;
  const program = (runtime: typeof MadeApp, ask = admit) =>
    runtime.installedAppProgram(path, manifest.label, folderOf(id), id, carried, shipped, ask);
  const admitHere: AdmitProgram | undefined =
    admit && ((file) => admit({ ...file, parent: startWindow(id) }));
  const startAhead: AdmitProgram = async (file) => {
    const start = await import("../sdk/system/scripting/internal/script-run.ts");
    await start.checkStartAhead(id, file);
  };
  return {
    ...manifest,
    module: () =>
      import("../sdk/wren/runtime/made-app.ts").then((runtime) =>
        runtime.installedAppModule(id, kind, program(runtime, ahead ? startAhead : admitHere)),
      ),
    ...(ahead
      ? {
          mayStart: async (ask: boolean) => {
            const [runtime, droplets] = await Promise.all([
              import("../sdk/wren/runtime/made-app.ts"),
              import("../sdk/wren/droplets.ts"),
            ]);
            return droplets.saverMayStart(
              id,
              manifest.label,
              (asked) => program(runtime, asked)(),
              ask,
            );
          },
        }
      : {}),
    ...(verbNames.length
      ? {
          scripting: () =>
            import("../sdk/wren/droplets.ts").then((droplets) =>
              droplets.madeAppVerbs(id, verbNames),
            ),
        }
      : {}),
  };
}

/** Every app entry comes from the same installed file; no parallel catalog.
 *  `carried` is the project when it is not a file at `path` (a packaged
 *  app's resources: its text and libraries); without it a launch reads
 *  `path`. `shipped`: the file is one the desktop ships (a bundled `.wap`
 *  the /Apps volume serves), so its program is trusted like a native app;
 *  `admit` is asked about any other before it runs. */
export function installedWrapRows(
  path: string,
  project: ProjectDoc,
  carried?: CarriedProject,
  shipped = false,
  admit?: AdmitProgram,
): Array<[string, AppManifest]> {
  const icon = project.project.icon;
  const { app } = project.project;
  // The project claims one scheme, so one entry holds it: the window app
  // (the default Run Target when it is one), never a wallpaper twin.
  // Every entry claiming it made the registry warn and hand the scheme to
  // whichever came first — Serpent's wallpaper.
  const target = defaultRunTarget(project);
  const schemeOwner = (
    target?.kind === "app"
      ? target
      : (app.entries.find((entry) => entry.kind === "app") ?? target ?? itemAt(app.entries, 0))
  )?.id;
  const { scheme: _scheme, ...appWithoutScheme } = app;
  return app.entries.map((entry) => {
    const manifest: Omit<AppManifest, "module"> = {
      label: entry.label,
      kind: entry.kind,
      category: entry.category,
      icon: icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : "px-wrench",
      description: project.project.description,
      ...(project.project.keywords?.length ? { keywords: [...project.project.keywords] } : {}),
      ...madeAppRegistryFields(entry.id === schemeOwner ? app : appWithoutScheme, entry.id),
      ...(entry.startMenu === false ? { startMenu: false } : {}),
      ...(project.resources?.some((resource) => resource.name === "Help.md")
        ? { help: `wap:${path}` }
        : {}),
      installedPath: path,
    };
    return [entry.id, installedApp(entry.id, path, manifest, carried, shipped, admit)];
  });
}
