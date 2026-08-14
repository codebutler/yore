// Generate the browsable surface for a committed baseline gallery:
//   bun baseline-index.mjs <shotsDir> <fullSha> <repoTreeAtSha>
//
// Writes <shotsDir>/index.md (provenance header + eyeball gallery, each app
// tagged toolkit/classic) and a sidecar <name>.md per PNG (the repo-wide
// screenshot convention — see CLAUDE.md "Screenshots live in-repo").
// The eyeball step is the point: a pixel count alone can be vacuously "fine"
// (.claude/rules/gui-apps.md, screenshot-harness traps), so the gallery makes
// every capture a thing a human actually looks at.

import { readdir, readFile, writeFile, access } from "node:fs/promises";
import { PNG } from "pngjs";

const [dir, sha, tree] = process.argv.slice(2);
if (!dir || !sha || !tree) {
  console.error("usage: bun baseline-index.mjs <shotsDir> <fullSha> <repoTreeAtSha>");
  process.exit(1);
}
const sha8 = sha.slice(0, 8);
const today = new Date().toISOString().slice(0, 10);
const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, "utf8"));
const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  );

// Classify a shot: windowed app → toolkit (view.ts) / classic (template.html
// or a template-less frame app); `sys-*` + the scene catalog → system scene.
async function classify(name) {
  const id = name.replace(/__\d+$/, "");
  const app = `${tree}/js/apps/${id}`;
  if (!(await exists(app)))
    return { id, kind: "scene", area: "system scene (see SCENES in shoot-windows.mjs)" };
  if (await exists(`${app}/view.ts`)) return { id, kind: "toolkit", area: `js/apps/${id}/` };
  if (await exists(`${app}/template.html`)) return { id, kind: "classic", area: `js/apps/${id}/` };
  return { id, kind: "classic (frame)", area: `js/apps/${id}/` };
}

const pngs = (await readdir(dir)).filter((f) => f.endsWith(".png")).sort();
const rows = [];
for (const f of pngs) {
  const name = f.replace(/\.png$/, "");
  const { width, height } = PNG.sync.read(await readFile(`${dir}/${f}`));
  const c = await classify(name);
  rows.push({ name, f, width, height, ...c });

  await writeFile(
    `${dir}/${name}.md`,
    `# Baseline: ${name}

**Shows:** the \`${name}\` window as it painted at commit ${sha8} (pre-port baseline).
**Area:** ${c.area}
**Used in:** epic #420 Phase 0 baseline gallery · commit ${sha8}
**Captured:** ${today}

![${name} at ${sha8}](./${f})
`,
  );
}

const counts = rows.reduce((m, r) => ((m[r.kind] = (m[r.kind] || 0) + 1), m), {});
const suspects = Object.entries(manifest.suspect || {});
const errors = Object.entries(manifest.errors || {});
const cell = (r) =>
  `<td><b>${r.name}</b> <i>(${r.kind}, ${r.width}×${r.height})</i><br><img src="./${r.f}" width="260"></td>`;
const grid = [];
for (let i = 0; i < rows.length; i += 3)
  grid.push(
    `<tr>${rows
      .slice(i, i + 3)
      .map(cell)
      .join("")}</tr>`,
  );

await writeFile(
  `${dir}/index.md`,
  `# Window baselines @ ${sha8}

The visual **spec** for the toolkit migration (epic #420): every window as it
painted at commit \`${sha}\`, captured ${today} by
\`scripts/visual/baseline.sh\`. A port's byte-diff runs against a fresh shoot
of its own pre-port rev (see \`.claude/rules/gui-apps.md\`); this gallery is
the eyeball reference — what "correct" looked like when the migration started.

**${rows.length} windows** — ${Object.entries(counts)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ")}.
${suspects.length ? `\n> ⚠️ Flagged near-blank by the harness (verify by eye): ${suspects.map(([n]) => `\`${n}\``).join(", ")}\n` : ""}${errors.length ? `\n<details><summary>${errors.length} not captured (skipped/failed)</summary>\n\n${errors.map(([n, e]) => `- \`${n}\`: ${e}`).join("\n")}\n\n</details>\n` : ""}
<table>
${grid.join("\n")}
</table>
`,
);

console.log(`index.md + ${rows.length} sidecars → ${dir}`);
