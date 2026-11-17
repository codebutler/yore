import { z } from "zod";
/** @import * as ZodTypes from "zod" */
// Browser acceptance for #1264; the pinned agent-browser CLI is the only driver.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const root = fileURLToPath(new URL("../..", import.meta.url));
/** @type {Record<string,string|undefined>} */
const args = {};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 2)
  args[argv[index].replace(/^--/, "")] = argv.at(index + 1);
const geometrySchema = z.record(
  z.string(),
  z.array(
    z.looseObject({
      app: z.string().nullable(),
      display: z.string(),
      text: z.string().optional(),
      rect: z.looseObject({
        x: z.number(),
        y: z.number(),
        left: z.number(),
        top: z.number(),
        right: z.number(),
        bottom: z.number(),
        width: z.number(),
        height: z.number(),
      }),
    }),
  ),
);
if (!args.before || !args.after || !args.out)
  throw new Error(
    "Usage: bun scripts/visual/check-dom-css-matrix.mjs --before URL --after URL --out DIR",
  );
const cli = root + "/node_modules/.bin/agent-browser";
const directory = resolve(args.out);
mkdirSync(directory, { recursive: true });
const scenarios = [
  { name: "attached-sheet", theme: "dark", width: 1280, height: 800, scale: 1, sheet: true },
  { name: "dark-bottom", theme: "dark", width: 1280, height: 800, scale: 1, edge: "bottom" },
  { name: "light-top", theme: "light", width: 1200, height: 800, scale: 1, edge: "top" },
  { name: "light-narrow-left", theme: "light", width: 620, height: 720, scale: 2, edge: "left" },
  { name: "dark-retina-right", theme: "dark", width: 900, height: 700, scale: 2, edge: "right" },
  {
    name: "mobile-alert",
    theme: "dark",
    width: 390,
    height: 844,
    scale: 2,
    mobile: true,
    dialog: true,
  },
  {
    name: "mobile-group",
    theme: "light",
    width: 390,
    height: 844,
    scale: 2,
    mobile: true,
    app: "amp",
  },
].filter((scenario) => !args.only || scenario.name === args.only);
for (const side of ["before", "after"]) {
  const session = `pc-css-matrix-${side}-${String(process.pid)}`;
  /** @param {...string} args */
  const run = (...args) => {
    const result = spawnSync(cli, ["--session", session, ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 60000,
    });
    if (result.status !== 0) throw new Error(args.join(" ") + "\n" + result.stdout + result.stderr);
    return result.stdout;
  };
  /** @param {string} source @returns {unknown} */
  const evaluate = (source) => {
    const value = /** @type {unknown} */ (JSON.parse(run("--json", "eval", source)));
    const envelope = z.looseObject({ data: z.looseObject({ result: z.unknown() }) }).parse(value);
    return envelope.data.result;
  };
  try {
    for (const scenario of scenarios) {
      run("set", "media", scenario.theme);
      run(
        "set",
        "viewport",
        String(scenario.width),
        String(scenario.height),
        String(scenario.scale),
      );
      run(
        "open",
        `${args[side].replace(/\/$/, "")}/?user=CssMatrix-${String(process.pid)}&saver=0&welcome=0&mobile=${String(scenario.mobile ? 1 : 0)}`,
      );
      evaluate('localStorage.setItem("yore.boot.mobileWarningDismissed","1")');
      evaluate(
        `(async()=>{await import('/shell/main.ts');${scenario.edge ? `(await import('/shell/taskbar/edge.ts')).applyEdge('${scenario.edge}');` : ""}${scenario.dialog ? `void (await import('/sdk/system/dialog.ts')).alertDialog('Your changes have been saved.',{title:'Saved'});` : `await (await import('/sdk/system/apps.ts')).openApp('${scenario.app ?? "calc"}');`}return true})()`,
      );
      if (scenario.sheet) {
        evaluate(
          `(async()=>{const apps=await import('/sdk/system/apps.ts');const [parent]=apps.appWindows('calc');void (await import('/sdk/system/dialog.ts')).alertDialog('Your changes have been saved.',{title:'Saved',parent});return true})()`,
        );
      }
      run("wait", "600");
      if (!scenario.mobile && !scenario.sheet) {
        for (const key of ["7", "+", "2", "Enter"]) run("press", key);
      }
      if (!scenario.mobile && !scenario.sheet)
        assert.equal(
          evaluate(
            `(()=>{const find=r=>r.querySelector('[aria-label="Calculator display"]')||[...r.querySelectorAll('*')].map(e=>e.shadowRoot&&find(e.shadowRoot)).find(Boolean);return find(document)?.textContent})()`,
          ),
          "9",
          "Calculator keyboard arithmetic",
        );
      const geometry = geometrySchema.parse(
        evaluate(
          `(()=>{const selectors=['#yore-taskbar','#yore-quick-launch','#yore-clock','.yore-window'];return Object.fromEntries(selectors.map(s=>[s,[...document.querySelectorAll(s)].map(e=>({app:e.getAttribute('app'),rect:e.getBoundingClientRect().toJSON(),display:getComputedStyle(e).display,text:e.innerText}))]));})()`,
        ),
      );
      writeFileSync(
        `${directory}/${side}-${scenario.name}.json`,
        JSON.stringify(geometry, null, 2),
      );
      run("screenshot", `${directory}/${side}-${scenario.name}.png`);
      console.log(
        side,
        scenario.name,
        JSON.stringify(geometry[".yore-window"].map((x) => ({ app: x.app, rect: x.rect }))),
      );
      if (scenario.dialog || scenario.sheet) {
        run("press", "Enter");
        run("wait", "350");
        assert.equal(
          evaluate("document.querySelectorAll('.yore-dialog').length"),
          0,
          "Enter dismisses alert",
        );
      }
    }
  } finally {
    run("close");
  }
}

const results = scenarios.map(({ name }) => {
  /** @param {string} side */
  const read = (side) =>
    geometrySchema.parse(JSON.parse(readFileSync(`${directory}/${side}-${name}.json`, "utf8")));
  /** @param {ZodTypes.infer<typeof geometrySchema>} value */
  const geometry = (value) =>
    Object.fromEntries(
      Object.entries(value).map(([key, values]) => [
        key,
        values.map(({ text: _text, ...rest }) => rest),
      ]),
    );
  assert.deepEqual(geometry(read("after")), geometry(read("before")), name + " geometry");
  return { name, geometry: "equal" };
});
writeFileSync(`${directory}/results.json`, JSON.stringify(results, null, 2) + "\n");
console.log(
  "PASS CSS matrix: themes, four docks, narrow viewport, 1x/2x, mobile dialog/group, attached sheet, arithmetic and dismissal",
);
