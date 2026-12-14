// A new Toolbox default must not reinterpret sizing in existing shipped files.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseProject, serializeProject } from "../../sdk/wren/runtime/project-model.ts";
import { readYaml } from "../../sdk/wren/runtime/project-yaml.ts";

interface SavedControl {
  id: string;
  width: number;
  height: number;
  props?: Record<string, unknown>;
}
interface SavedProject {
  windows: Array<{ id: string; controls: SavedControl[] }>;
}

const root = fileURLToPath(new URL("../../", import.meta.url));
function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing ${label}`);
  return value;
}
for (const file of new Bun.Glob("apps/**/*.{wap,wrench}").scanSync(root)) {
  const source = readFileSync(new URL(file, new URL("../../", import.meta.url)), "utf8");
  if (!/type: (Button|ListView)\b/.test(source)) continue;
  test(`${file}: saved button and list geometry survives loading and saving`, () => {
    const raw = readYaml(source) as SavedProject;
    const project = parseProject(source);
    const roundTrip = parseProject(serializeProject(project));
    for (const form of project.forms) {
      for (const control of form.doc.controls) {
        if (control.type !== "Button" && control.type !== "ListView") continue;
        const savedForm = required(
          raw.windows.find((f) => f.id === form.id),
          "saved form",
        );
        const saved = required(
          savedForm.controls.find((c) => c.id === control.id),
          "saved control",
        );
        const roundTripForm = required(
          roundTrip.forms.find((f) => f.id === form.id),
          "round-trip form",
        );
        const again = required(
          roundTripForm.doc.controls.find((c) => c.id === control.id),
          "round-trip control",
        );
        for (const key of ["widthSizing", "heightSizing"] as const) {
          expect(control.props[key]).toBe(saved.props?.[key] ?? "fixed");
          expect(again.props[key]).toBe(control.props[key]);
        }
        expect([control.width, control.height]).toEqual([saved.width, saved.height]);
        expect([again.width, again.height]).toEqual([saved.width, saved.height]);
      }
    }
  });
}
