// Import edges in their POST-reorg shape, for the two gates that enforce the
// reorganized tree (scripts/check-public-imports.mjs,
// scripts/check-layer-direction.mjs; plan
// docs/superpowers/plans/2026-09-24-ts-tree-reorg.md § 4.4).
//
// Every path is "virtualized" through the committed map before a rule sees
// it: today sdk/system/dialog.ts is judged as sdk/system/dialog.ts, and after area 3a
// moves it the real path IS that, so it maps to itself. The rules and the
// ledgers are therefore written once, in the target layout, and keep their
// meaning through every move.

import { z } from "zod";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles, makeTree, resolveSpecifier, specifierSites } from "./migrate-tree.mjs";
import { createPathMapper, loadTreeMap } from "./tree-map.mjs";

const CODE = /\.(ts|tsx|js|mjs)$/;
const TEST = /\.test\.[cm]?[jt]sx?$|\.fixture\.[cm]?[jt]sx?$|(^|\/)fixtures\//;

/**
 * Every module edge whose importer's virtual path satisfies `from`.
 * Tests and fixtures are excluded: they may reach into what they test.
 * @param {string} root
 * @param {(virtualPath: string) => boolean} from
 */
export function collectEdges(root, from) {
  const map = loadTreeMap(root);
  const mapper = createPathMapper(map);
  const files = listFiles(root);
  const tree = makeTree(root, files);
  const edges = [];
  for (const file of files) {
    if (!CODE.test(file) || TEST.test(file) || file.endsWith(".d.ts")) continue;
    const vFrom = mapper.final(file);
    if (!from(vFrom)) continue;
    const { sites } = specifierSites(file, readFileSync(join(root, file), "utf8"));
    for (const s of sites) {
      // Module edges only: a `new URL` of an asset (a wasm, an image) is not
      // an import, but a worker's module is.
      if (s.kind === "url" && !CODE.test(s.spec.replace(/[?#].*$/, ""))) continue;
      // A plain path string (the codemod rewrites those) is not an import
      // site, even when it is later handed to import(): the gates judge the
      // module graph a reader sees, as before.
      if (s.kind === "string" || s.kind === "template") continue;
      const r = resolveSpecifier(tree, mapper, file, s.spec);
      if (!r || r.unresolved) continue;
      const target = r.stale ? r.now : r.target;
      edges.push({
        file,
        line: s.line,
        spec: s.spec,
        from: vFrom,
        to: mapper.final(target),
        typeOnly: s.typeOnly,
      });
    }
  }
  return edges;
}

/**
 * A delete-only ledger gate: fail on a violation the ledger does not list,
 * and on a ledger line nothing violates any more (turn the ratchet). The
 * ledger is a sorted JSON array of "from -> to" in virtual paths, each
 * optionally followed by "  // note".
 * `--write-ledger` rewrites it from the current violations (seeding only).
 */
/**
 * @param {{ root: string, name: string, ledgerFile: string,
 * violations: (ReturnType<typeof collectEdges>[number] & { why: string | null })[],
 * ok: (count: number) => string, explain: string }} options
 */
export function runLedgerGate({ root, name, ledgerFile, violations, ok, explain }) {
  const keys = [...new Set(violations.map((v) => `${v.from} -> ${v.to}`))].sort();
  const ledgerPath = join(root, ledgerFile);
  // An entry may carry a note after "  // " (why it is there, who fixes it).
  /** @type {Map<string, string>} */
  const ledger = new Map();
  for (const entry of z.array(z.string()).parse(JSON.parse(readFileSync(ledgerPath, "utf8")))) {
    const [key, note = ""] = entry.split(/\s+\/\/\s*/);
    ledger.set(key, note);
  }
  if (process.argv.includes("--write-ledger")) {
    const lines = keys.map((k) => {
      const note = ledger.get(k);
      return note ? `${k}  // ${note}` : k;
    });
    writeFileSync(ledgerPath, `${JSON.stringify(lines, null, 2)}\n`);
    console.log(`${name}: wrote ${String(keys.length)} ledger entries to ${ledgerFile}`);
    return true;
  }
  const fresh = violations.filter((v) => !ledger.has(`${v.from} -> ${v.to}`));
  const stale = [...ledger.keys()].filter((k) => !keys.includes(k));
  if (!fresh.length && !stale.length) {
    console.log(ok(ledger.size));
    return true;
  }
  if (fresh.length) {
    console.error(`\n✗ ${name}: ${explain}\n`);
    for (const v of fresh)
      console.error(
        `  ${v.file}:${String(v.line)}: imports ${v.spec}\n      (${v.from} -> ${v.to}: ${v.why ?? ""})`,
      );
  }
  if (stale.length) {
    console.error(
      `\n✗ ${name}: ${ledgerFile} lists edges that no longer exist — delete them (the ledger is delete-only):\n`,
    );
    for (const k of stale) console.error(`  ${k}`);
  }
  return false;
}
