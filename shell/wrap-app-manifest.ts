// An installed Wrap's YAML is its complete app manifest. This builder adds
// only the runtime hooks that cannot be represented as YAML values.
import { appPath, type AppManifest } from "../sdk/system/apps.ts";
import { madeAppRegistryFields } from "../sdk/system/scripting/internal/droplet-manifest.ts";
import type { ProjectDoc } from "../sdk/wren/runtime/project-model.ts";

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
): AppManifest {
  const kind = madeKind(id, manifest.kind);
  const verbNames = Object.keys(manifest.verbs ?? {});
  return {
    ...manifest,
    module: () =>
      import("../sdk/wren/runtime/made-app.ts").then((runtime) =>
        runtime.installedAppModule(
          id,
          kind,
          runtime.installedAppProgram(path, manifest.label, folderOf(id), id),
        ),
      ),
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

/** Every app entry comes from the same installed file; no parallel catalog. */
export function installedWrapRows(path: string, project: ProjectDoc): Array<[string, AppManifest]> {
  const icon = project.project.icon;
  return project.project.app.entries.map((entry) => {
    const manifest: Omit<AppManifest, "module"> = {
      label: entry.label,
      kind: entry.kind,
      category: entry.category,
      icon: icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : "px-wrench",
      description: project.project.description,
      ...(project.project.keywords?.length ? { keywords: [...project.project.keywords] } : {}),
      ...madeAppRegistryFields(project.project.app, entry.id),
      ...(entry.startMenu === false ? { startMenu: false } : {}),
      ...(project.resources?.some((resource) => resource.name === "Help.md")
        ? { help: `wrap:${path}` }
        : {}),
      installedPath: path,
    };
    return [entry.id, installedApp(entry.id, path, manifest)];
  });
}
