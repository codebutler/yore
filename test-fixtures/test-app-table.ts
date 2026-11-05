// Headless catalog for tests that exercise the full installed app surface.
// Production gets these rows from the Wrap provider after VFS init.
import { readFile } from "node:fs/promises";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { APP_TABLE } from "../shell/app-table.ts";
import { installedWrapRows } from "../shell/wrap-app-manifest.ts";
import { SHIPPED_WRAP_PROJECTS } from "../shell/bundled-wap-catalog.ts";

const projects = await Promise.all(
  SHIPPED_WRAP_PROJECTS.map(async ({ path, url }) =>
    installedWrapRows(path, parseProject(await readFile(new URL(url), "utf8"))),
  ),
);

export const TEST_APP_TABLE = Object.freeze({
  ...APP_TABLE,
  ...Object.fromEntries(projects.flat()),
});
