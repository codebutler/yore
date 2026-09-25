// The generated round trip for Wrench's controls (bindings plan §7): for
// every control type, from its descriptor alone, set each writable host
// property from Wren and read it back through the generated class, the
// generated dispatcher and the real control (built as runtime.ts builds it,
// answered by control-host.ts). A prop or method the control does not
// answer fails here, not in a user's program.

import { describe, expect, test } from "bun:test";
import { lineage, type PropDesc } from "../../wren/bindings/define.ts";
import type { WrenType } from "../../wren/bindings/types.ts";
import { addControl, setCode } from "../form-model.ts";
import { blankProject, replaceForm } from "../project-model.ts";
import { startTestRun } from "../test-run.ts";
import { CONTROL_TYPES } from "./registry.ts";

/** A Wren value of `type` different from a new control's, or null when the
 *  round trip cannot pick one (the prop is not stored, or is its own). */
function sample(key: string, type: WrenType): string | null {
  switch (type.type) {
    case "text":
    case "string":
      return JSON.stringify(`${key} %`).replace(/%/g, "\\%");
    case "path":
      return '"/Home/Pictures"';
    case "num":
      return "37";
    case "int":
      return "3";
    case "bool":
      return "false";
    case "enum":
      return JSON.stringify(type.options!.at(-1));
    case "color":
      return '"#336699"';
    case "value":
      return type.cls!.name === "Font" ? 'Font.new("code", 12, true, false, true)' : null;
    default:
      return null;
  }
}

describe("every control type's descriptor round-trips through the real host", () => {
  for (const kind of CONTROL_TYPES) {
    test(kind.label, async () => {
      let p = blankProject();
      const added = addControl(p.forms[0]!.doc, kind.type, { rect: { x: 10, y: 10 }, id: "c_1" });
      p = replaceForm(p, "f_1", setCode(added.doc, "class Form1 is Form {}"));
      const name = added.doc.controls[0]!.name;
      const run = await startTestRun(p);
      const props = new Map<string, PropDesc>();
      for (const c of lineage(kind.desc))
        for (const [k, prop] of Object.entries(c.props)) props.set(k, prop);
      // Outside the form's code a control is Forms.<Form>.<name> (M2).
      const lines: string[] = ['import "std/font" for Font', `var c = Forms.Form1.${name}`];
      const keys: string[] = [];
      for (const [key, prop] of props) {
        // The designer's props (a list's selection needs items: list-ops.test.ts).
        if (prop.where !== "host" || prop.readOnly || prop.internal || !prop.design) continue;
        const value = sample(key, prop.type);
        if (value === null) continue;
        lines.push(`c.${key} = ${value}`, `System.print("${key} %(c.${key} == ${value})")`);
        keys.push(key);
      }
      // Every method is answered (the host was assembled from the descriptor).
      const rc = await run.vm.interpret(lines.join("\n"));
      expect(run.vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(run.vm.output()).toBe(keys.map((k) => `${k} true\n`).join(""));
      run.vm.dispose();
    });
  }
});
