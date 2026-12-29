// The packages the shipped apps declare, against the catalog: Packages lists
// one no app uses only when its row is marked `alone`, so a row nobody
// declares would leave the desktop with no way to install it.
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  componentTree,
  initialChecks,
  pickedPackages,
  toggleRow,
  type ComponentsRequest,
} from "../apps/installer/components.ts";
import { TOOLS_DISCS } from "../apps/machines/tools-discs.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import type { PackageEntry } from "../sdk/system/packages/internal/registry.ts";
import { getPackage, listPackages } from "../sdk/system/packages/internal/registry.ts";
import { installAppCore, planComponents } from "../sdk/system/packages/internal/install.ts";
import { bindVfsFolders } from "../sdk/system/testing/internal/folders.ts";
import { APP_TABLE } from "./app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";
import { installedWrapRows } from "./wrap-app-manifest.ts";

const idsOf = (packages: (typeof APP_TABLE)[string]["packages"]) =>
  (packages ?? []).map((each) => (typeof each === "string" ? each : each.id));

test("every package of the catalog is an app's, or marked as useful alone", async () => {
  const declared = new Set(Object.values(APP_TABLE).flatMap((each) => idsOf(each.packages)));
  for (const wap of SHIPPED_WRAP_PROJECTS) {
    const project = parseProject(await readFile(new URL(wap.url), "utf8"));
    for (const [, row] of installedWrapRows(wap.path, project))
      for (const id of idsOf(row.packages)) declared.add(id);
  }
  const unowned = listPackages()
    .filter((each) => !each.alone && !declared.has(each.pkgId))
    .map((each) => each.pkgId);
  expect(unowned).toEqual([]);
  for (const id of declared) expect(getPackage(id).pkgId).toBe(id);
});

test("Machines declares every tools disc its CD menu inserts", () => {
  const ids = idsOf(APP_TABLE.machines?.packages);
  for (const disc of TOOLS_DISCS) expect(ids).toContain(disc.pkgId);
});

/** The Setup page of `app`, with `unpublished` having nothing to install. */
async function setupOf(app: string, unpublished: string): Promise<ComponentsRequest> {
  const release = bindVfsFolders();
  try {
    const specs = (APP_TABLE[app]?.packages ?? []).map((each) =>
      typeof each === "string" ? { id: each } : each,
    );
    const entries = specs.map(({ id }) => ({
      ...getPackage(id),
      ...(id === unpublished ? { unpublished: true } : {}),
    })) as PackageEntry[];
    let shown: ComponentsRequest | undefined;
    const components = await planComponents(entries, specs, () => Promise.resolve(null));
    await installAppCore({ appTitle: app, appId: app, components }, {
      ui: {
        chooseComponents: (request: ComponentsRequest) => {
          shown = request;
          return Promise.resolve(null);
        },
      },
    } as unknown as Parameters<typeof installAppCore>[1]).catch(() => {});
    if (!shown) throw new Error("Setup showed no components");
    return shown;
  } finally {
    release();
  }
}

describe("Setup", () => {
  test("Atlas offers the Japan boundaries among its extras, unchecked", async () => {
    const request = await setupOf("atlas", "");
    const extras = componentTree(request, initialChecks(request.components)).find(
      (row) => row.label === "Extras",
    );
    const japan = extras?.children?.find((row) => row.id === "pkg:atlas-japan-boundaries");
    expect(japan).toMatchObject({ label: "Japan municipal boundaries", check: "off" });
    expect(japan?.checkDisabled).toBe(false);
  });

  test("Machines offers its tools discs beside System 7.5, unchecked", async () => {
    const request = await setupOf("machines", "");
    const rows = componentTree(request, initialChecks(request.components));
    expect(rows.map((row) => row.label)).toEqual([
      "machines (required)",
      "Mac OS — System 7.5",
      "VirtIO Windows Drivers",
      "SPICE Guest Tools",
      "VMware Tools for Windows",
    ]);
    expect(rows.slice(1).every((row) => row.check === "off" && !row.checkDisabled)).toBe(true);
  });

  for (const [app, id] of [
    ["atlas", "atlas-japan-boundaries"],
    ["machines", "virtio-win"],
  ] as const)
    test(`${app} greys ${id} while it is not published, and never installs it`, async () => {
      const request = await setupOf(app, id);
      const row = (checks: ReadonlySet<string>) =>
        componentTree(request, checks)
          .flatMap((each) => [each, ...(each.children ?? [])])
          .find((each) => each.id === `pkg:${id}`);
      expect(row(new Set())).toMatchObject({
        muted: true,
        checkDisabled: true,
        detail: "Not published yet",
      });
      const checks = toggleRow(request, new Set(), `pkg:${id}`, true);
      expect(pickedPackages(request.components, checks)).toEqual([]);
    });
});
