import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { analyzeUnit } from "../../sdk/wren/language/scopes.ts";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";

const dir = new URL("./samples/", import.meta.url);

for (const file of readdirSync(dir).filter((name) => name.endsWith(".wrench"))) {
  test(`${file}: fields and parameters have type annotations`, () => {
    const project = parseProject(readFileSync(new URL(file, dir), "utf8"));
    const units = [
      ...[...project.forms, ...project.userControls].map((form) => ({
        id: form.id,
        code: form.doc.code,
      })),
      ...project.modules,
    ];
    const missing: string[] = [];
    for (const unit of units) {
      const scopes = analyzeUnit(unit.code);
      for (const [name, fields] of scopes.fields) {
        for (const field of fields) {
          if (!field.annotation) missing.push(`${unit.id} ${name}.${field.name}`);
        }
      }
      // Includes private helpers, constructors, setters and callback blocks.
      for (const param of scopes.locals) {
        if (param.kind === "param" && !param.annotation) {
          missing.push(`${unit.id}:${String(param.at.line)} ${param.name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
}
