// The app `yore-wap <file>` runs: the project in that file, read as it starts,
// or the Wren script it is.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { defaultRunTarget, parseProject } from "../../../sdk/wren/runtime/project-model.ts";
import { installedWrapRows } from "../../../shell/wrap-app-manifest.ts";
import { dropletRegistration } from "../../../sdk/system/scripting/internal/droplet-manifest.ts";
import { checkMayStart } from "../../../sdk/system/scripting/internal/script-run.ts";
import {
  launchCommands,
  parseDesktopEntry,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { SHEBANG } from "../../../sdk/platform/native/linux/made-apps.ts";
import type { AppPackage } from "../scriptc/standalone/package.ts";

type Environment = Readonly<Record<string, string | undefined>>;

const dataFolder = (environment: Environment) =>
  environment["XDG_DATA_HOME"] || join(homedir(), ".local/share");

/** What the user knows an app installed here by; null for any other file,
 *  which is known by its own name and not by the one it gives itself. */
function installedName(name: string, path: string, environment: Environment): string | null {
  try {
    const file = `computer.yore.wap.${name}.desktop`;
    const entry = parseDesktopEntry(
      name,
      readFileSync(join(dataFolder(environment), "applications", file), "utf8"),
    );
    return entry && launchCommands(entry).some((command) => command.includes(path))
      ? entry.name
      : null;
  } catch {
    return null;
  }
}

/** The libraries an app made in Wrench was made with (made-apps.ts). */
function librariesOf(name: string, environment: Environment): Record<string, string> {
  const data = dataFolder(environment);
  let text: string;
  try {
    text = readFileSync(join(data, "yore/wap", `${name}.libraries.json`), "utf8");
  } catch {
    return {};
  }
  const found: unknown = JSON.parse(text);
  if (!found || typeof found !== "object") return {};
  return Object.fromEntries(
    Object.entries(found).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** A Wren script (`.wren`) as an app: a droplet, whose window is its console.
 *  Closing that ends it. */
function scriptPackage(path: string, id: string): AppPackage {
  const { label, icon, description } = dropletRegistration(
    { name: basename(path), type: "wren" },
    true,
  );
  return {
    initialApp: id,
    catalog: {
      [id]: {
        kind: "app",
        label,
        icon,
        description,
        category: "accessories",
        startMenu: false,
        module: () =>
          import("../../../sdk/wren/droplets.ts").then(({ scriptFileModule }) =>
            scriptFileModule(id, path),
          ),
      },
    },
  };
}

/** The package of the file `$YORE_WAP`, whose program is called `$YORE_APP`
 *  (yore-launch.c gives both), and the `companions` carried beside it. */
export function readWapPackage(
  environment: Environment,
  companions: AppPackage["catalog"] = {},
): AppPackage {
  const path = environment["YORE_WAP"];
  if (!path) throw new Error("usage: yore-wap <file.wap> [what to open…]");
  if (/\.wren$/i.test(path)) {
    const { initialApp, catalog } = scriptPackage(path, environment["YORE_APP"] ?? "wap.script");
    return { initialApp, catalog: { ...catalog, ...companions } };
  }
  // Less the line that makes an installed app a program: what is left is the
  // text Make App noted as written here.
  const text = readFileSync(path, "utf8");
  const body = text.startsWith(SHEBANG) ? text.slice(SHEBANG.length) : text;
  const project = parseProject(body);
  const target = defaultRunTarget(project);
  const app =
    target?.kind === "app"
      ? target
      : project.project.app.entries.find(({ kind }) => kind === "app");
  if (!app) throw new Error(`${path} holds no app that opens a window.`);
  const name = (environment["YORE_APP"] ?? "").replace(/^wap\./, "");
  const carried = {
    text: () => Promise.resolve(body),
    libraries: librariesOf(name, environment),
  };
  // Nothing says where the file came from: one not made here is asked about.
  const installed = installedName(name, path, environment);
  const rows = installedWrapRows(path, project, carried, false, (program) =>
    checkMayStart(installed === null ? program : { ...program, name: installed }),
  );
  return {
    initialApp: app.id,
    catalog: { ...Object.fromEntries(rows.filter(([id]) => id === app.id)), ...companions },
  };
}
