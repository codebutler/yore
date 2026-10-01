// Built-in made apps: apps that ship as a Wrench project in their own folder
// (apps/<id>/<id>.wrench) instead of TypeScript code. The app's manifest is
// data (BuiltInAppManifest); `builtInApp` gives it the made-app runtime as
// its module, so it launches into run mode like a made app from the
// Droplets folder — under exactly the id the app table gives it, with the
// category, scheme and help its manifest declares. The project is read
// fresh at each launch and never written: "Open in Wrench" opens a copy.
//
// `builtInAppProblems` is the check that the manifest's claims (kind,
// scheme, file types, New ▸ rows, packages, verbs, events) agree with the
// project's own app block; shell/built-in-apps.test.ts runs it over the
// whole app table.

import { appPath, type AppManifest, type BuiltInAppManifest } from "../sdk/system/apps.ts";
import { madeAppRegistryFields } from "../sdk/system/scripting/internal/droplet-manifest.ts";

export type { BuiltInAppManifest };

type MadeKind = "app" | "game" | "wallpaper" | "saver";

function madeKind(id: string, kind: string): MadeKind {
  if (kind === "app" || kind === "game" || kind === "wallpaper" || kind === "saver") return kind;
  throw new Error(`${id}: a built-in made app is an app, game, wallpaper or saver, not ${kind}`);
}

/** The folder an app is listed in (Program.path), or /Apps. */
function folderOf(id: string): string {
  const path = appPath(id);
  return path ? path.slice(0, path.lastIndexOf("/")) || "/" : "/Apps";
}

async function projectText(manifest: BuiltInAppManifest): Promise<string> {
  const response = await fetch(manifest.wrench);
  if (!response.ok) throw new Error(`${manifest.wrench} is not there (${response.status})`);
  return response.text();
}

/** Copies the project into Documents and opens the copy in Wrench: the
 *  shipped project is never edited in place. */
async function openCopyInWrench(manifest: BuiltInAppManifest): Promise<void> {
  const [files, opener] = await Promise.all([
    import("../sdk/system/files.ts"),
    import("../sdk/system/files/internal/file-opener.ts"),
  ]);
  const body = await projectText(manifest);
  const name = await files.uniqueName("/Home/Documents", `${manifest.label}.wrench`);
  const entry = await files.write(`/Home/Documents/${name}`, {
    type: "wrench",
    creator: "wrench",
    body,
  });
  await opener.openEntryWith("wrench", entry);
}

/** The app-table row of a built-in made app. */
export function builtInApp(id: string, manifest: BuiltInAppManifest): AppManifest {
  const kind = madeKind(id, manifest.kind);
  const verbNames = Object.keys(manifest.verbs ?? {});
  return {
    ...manifest,
    // Lazy: the Wrench runtime loads on the app's first launch.
    module: () =>
      import("../sdk/wren/runtime/made-app.ts").then((m) =>
        m.builtInAppModule(
          id,
          kind,
          m.builtInProgram(manifest.wrench, manifest.label, folderOf(id)),
        ),
      ),
    contextItems: () => [{ label: "Open in Wrench", action: () => openCopyInWrench(manifest) }],
    // Its verbs (Apps.tell) run in its program, which starts on the first.
    ...(verbNames.length
      ? {
          scripting: () =>
            import("../sdk/wren/droplets.ts").then((d) => d.madeAppVerbs(id, verbNames)),
        }
      : {}),
  };
}

const CLAIMS = ["scheme", "opens", "openExts", "creates", "packages", "verbs", "events"] as const;

const shown = (value: unknown) => (value === undefined ? "none" : JSON.stringify(value));

/** Where a built-in made app's manifest and project disagree (empty when
 *  they agree). */
export async function builtInAppProblems(
  id: string,
  manifest: BuiltInAppManifest,
): Promise<string[]> {
  const problems: string[] = [];
  const { parseProject } = await import("../sdk/wren/runtime/project-model.ts");
  const project = parseProject(await projectText(manifest));
  const app = project.project.app;
  if (manifest.kind !== app.kind)
    problems.push(
      `${id}: the manifest's kind is "${manifest.kind}", the project's is "${app.kind}"`,
    );
  const fields: Record<string, unknown> = madeAppRegistryFields(app, id);
  for (const claim of CLAIMS) {
    const declared = manifest[claim];
    const expected = fields[claim];
    if (JSON.stringify(declared) !== JSON.stringify(expected))
      problems.push(
        `${id}: the manifest's ${claim} is ${shown(declared)}, the project's is ${shown(expected)}`,
      );
  }
  if (!manifest.category) problems.push(`${id}: no category`);
  if (!manifest.help) problems.push(`${id}: no help page`);
  return problems;
}
