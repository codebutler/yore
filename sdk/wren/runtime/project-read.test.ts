import { required as strictFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NATIVE_BUNDLED_WAPS } from "../../../shell/native-app-table.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { builtinControlMetadata, CONTROL_METADATA, controlShape } from "./controls/catalog.ts";
import { builtinControlType, controlTypes, effectiveDefaults } from "./controls/registry.ts";
import { parseFormRecord } from "./form-read.ts";
import { parseFormRecord as publicFormReader, formRecord } from "./form-model.ts";
import { parseProject } from "./project-read.ts";
import { parseProject as publicProjectReader, serializeProject } from "./project-model.ts";

const root = resolve(import.meta.dir, "../../..");

test("the public models retain the same readers and the catalog parses the real Calc project", () => {
  expect(publicProjectReader).toBe(parseProject);
  expect(publicFormReader).toBe(parseFormRecord);
  const body = readFileSync(resolve(root, "apps/calc/calc.wap"), "utf8");
  const project = parseProject(body);
  expect(parseProject(serializeProject(project))).toEqual(project);
  const catalog = strictFixture(
    NATIVE_BUNDLED_WAPS.find((wap) => wap.path === "/Apps/Accessories/Calc.wap"),
    'expected NATIVE_BUNDLED_WAPS.find((wap) => wap.path === "/Apps/Accessories/Calc.wap")',
  );
  expect(catalog.present(body)).toEqual({
    appId: "calc",
    launchable: true,
    label: "Calc",
    icon: { base: "px-calculator" },
    appError: null,
  });
  expect(
    strictFixture(project.forms[0], "expected project.forms[0]").doc.controls.length,
  ).toBeGreaterThan(10);
  expect(
    parseFormRecord(formRecord(strictFixture(project.forms[0], "expected project.forms[0]").doc)),
  ).toEqual(strictFixture(project.forms[0], "expected project.forms[0]").doc);
});

test("stored control metadata shares live defaults without probing derived widget properties", () => {
  expect(CONTROL_METADATA.map((type) => type.type)).toEqual(
    controlTypes().map((type) => type.type),
  );
  for (const design of DESIGNER_CONTROLS.filter((control) => !control.tray)) {
    const stored = strictFixture(
      builtinControlMetadata(design.widget),
      "expected builtinControlMetadata(design.widget)",
    );
    const live = strictFixture(
      builtinControlType(design.widget),
      "expected builtinControlType(design.widget)",
    );
    expect(stored.props).toEqual(live.props);
    expect(stored.defaultProps("sampleName")).toEqual(live.defaultProps("sampleName"));
    expect(controlShape(design.widget).defaultSize).toEqual(design.size);
    expect(controlShape(design.widget).minSize).toEqual(design.min);
    for (const row of design.rows.filter((row) => row.derived))
      expect(stored.defaultProps("sampleName")).not.toHaveProperty(row.key);
  }
  const button = strictFixture(
    builtinControlType("Button"),
    'expected builtinControlType("Button")',
  );
  expect(effectiveDefaults(button, { look: "tool" }, "button1")).toHaveProperty("padding");
});

test("the project reader has no live widget, prelude emitter or generated dispatch dependency", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "project-read.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(result.logs).toEqual([]);
  const inputs = Object.keys(strictFixture(result.metafile, "expected result.metafile").inputs);
  expect(inputs).toContain("sdk/wren/generated/designer/index.ts");
  expect(inputs).toContain("sdk/wren/generated/gui/toolkit/Window.ts");
  for (const path of inputs) {
    expect(path).not.toMatch(/sdk\/gui\/internal\/widgets\//);
    expect(path).not.toMatch(/sdk\/wren\/generated\/.*\/host\.ts$/);
  }
  for (const forbidden of [
    "sdk/gui/toolkit.ts",
    "sdk/wren/runtime/project-model.ts",
    "sdk/wren/runtime/form-model.ts",
    "sdk/wren/runtime/prelude.ts",
    "sdk/wren/runtime/controls/registry.ts",
    "sdk/wren/runtime/controls/widget-control.ts",
    "sdk/wren/bindings/dispatch.ts",
    "sdk/wren/generated/index.ts",
  ])
    expect(inputs).not.toContain(forbidden);
});
