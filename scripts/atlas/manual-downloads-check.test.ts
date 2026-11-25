import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHECKLIST_PATH,
  check,
  destination,
  loadManifest,
  makeFolders,
  parseManifest,
  renderMarkdown,
  type ManualManifest,
} from "./manual-downloads-check.ts";

describe("the manual-downloads manifest", () => {
  test("the checklist is generated from it", () => {
    const manifest = loadManifest();
    expect(readFileSync(CHECKLIST_PATH, "utf8")).toBe(renderMarkdown(manifest));
  });

  test("every entry has a folder under the NAS root", () => {
    const manifest = loadManifest();
    expect(manifest.root).toBe("/Volumes/mediaz/Data/GIS/manual");
    for (const entry of manifest.entries) {
      expect(destination(manifest.root, entry)).toBe(
        `${manifest.root}/${entry.source}/${entry.edition}`,
      );
    }
  });

  test("a gated entry without sign-up instructions is refused", () => {
    const bad = {
      root: "/x",
      checked: "2026-11-24",
      sections: [{ id: "account", title: "A", intro: "i" }],
      entries: [
        {
          section: "account",
          source: "s",
          edition: "e",
          title: "t",
          adds: "a",
          page: "p",
          steps: "s",
          licence: "l",
          files: [{ name: "f.zip" }],
        },
      ],
    };
    expect(() => parseManifest(JSON.stringify(bad))).toThrow(/signup/);
  });
});

describe("the checker", () => {
  const manifest: ManualManifest = {
    root: "/Volumes/never-touched",
    checked: "2026-11-24",
    sections: [{ id: "blocked", title: "B", intro: "i" }],
    entries: [
      {
        section: "blocked",
        source: "src",
        edition: "2005",
        title: "t",
        adds: "a",
        page: "p",
        steps: "s",
        licence: "l",
        files: [
          { name: "exact.zip", size: 4, sizeKind: "exact" },
          { name: "approx.zip", size: 100, sizeKind: "approx" },
          { name: "unknown.zip", sizeKind: "unknown" },
          { name: "absent.zip", size: 4, sizeKind: "exact" },
        ],
        tree: { pattern: "*.zip", count: 3 },
      },
    ],
  };

  test("reports present, missing, wrong size and a partial folder", () => {
    const root = mkdtempSync(join(tmpdir(), "atlas-manual-"));
    const [dir] = makeFolders(manifest, root);
    if (dir === undefined) throw new Error("no folder made");
    writeFileSync(join(dir, "exact.zip"), "12345");
    writeFileSync(join(dir, "approx.zip"), "x".repeat(110));
    writeFileSync(join(dir, "unknown.zip"), "anything");
    mkdirSync(join(dir, "031", "g"), { recursive: true });
    writeFileSync(join(dir, "031", "g", "tile.zip"), "t");
    const rows = check(manifest, root);
    const status = Object.fromEntries(rows.map((r) => [r.name, r.status]));
    expect(status).toEqual({
      "exact.zip": "wrong-size",
      "approx.zip": "present",
      "unknown.zip": "present",
      "absent.zip": "missing",
      "(*.zip)": "partial",
    });
  });
});
