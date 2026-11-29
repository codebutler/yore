import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIsoFromDir } from "../../lib/iso-builder.ts";
import { writeIsoReplacing } from "./iso-out.mjs";

let root = "";
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

/** A tiny laid-out disc, and an earlier, different one. */
function disc(): { dir: string; earlier: string; out: string } {
  root = mkdtempSync(join(tmpdir(), "iso-out-test-"));
  const dir = join(root, "disc");
  mkdirSync(join(dir, "routing"), { recursive: true });
  writeFileSync(join(dir, "meta.json"), '{"format":"street"}');
  writeFileSync(join(dir, "routing/graph.bin"), new Uint8Array(5000).fill(7));
  const earlier = join(root, "earlier");
  mkdirSync(earlier);
  writeFileSync(join(earlier, "roads.pmtiles"), new Uint8Array(300_000).fill(3));
  mkdirSync(join(root, "out"));
  return { dir, earlier, out: join(root, "out/atlas.iso") };
}

test("xorriso appends a session to an earlier ISO at the output path (the trap)", () => {
  const { dir, earlier, out } = disc();
  const fresh = join(root, "fresh.iso");
  buildIsoFromDir({ volumeLabel: "T", dir, out: fresh });
  buildIsoFromDir({ volumeLabel: "T", dir: earlier, out });
  buildIsoFromDir({ volumeLabel: "T", dir, out });
  expect(statSync(out).size).toBeGreaterThan(statSync(fresh).size);
});

test("a disc written over an earlier one is byte-identical to a fresh one", () => {
  const { dir, earlier, out } = disc();
  writeIsoReplacing({ volumeLabel: "T", dir, out });
  const fresh = readFileSync(out);
  writeIsoReplacing({ volumeLabel: "T", dir: earlier, out });
  writeIsoReplacing({ volumeLabel: "T", dir, out });
  expect(readFileSync(out).equals(fresh)).toBe(true);
  // A non-ISO file at the path, and a .part left by a crashed run, change nothing.
  writeFileSync(out, "previous disc");
  writeFileSync(`${out}.part`, readFileSync(out));
  writeIsoReplacing({ volumeLabel: "T", dir, out });
  expect(readFileSync(out).equals(fresh)).toBe(true);
  expect(() => statSync(`${out}.part`)).toThrow();
});
