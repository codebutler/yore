import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const PREPARE_PY = join(import.meta.dir, "prepare.py");
const CLOUDFLARE_STATIC_ASSET_LIMIT = 20_000;

function walkRelativeFiles(rootDir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...walkRelativeFiles(join(rootDir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

describe("infra/production/prepare.py", () => {
  let tmpParent = "";
  let releaseDir = "";
  let assetsDir = "";
  let stagedAssets = [];
  let stagedSet = new Set();

  beforeAll(() => {
    tmpParent = mkdtempSync(join(tmpdir(), "yore-prepare-test-"));
    releaseDir = join(tmpParent, "release");
    assetsDir = join(releaseDir, "assets");
    const result = spawnSync("python3", ["-B", PREPARE_PY, releaseDir], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    if (result.status !== 0) {
      throw new Error(`prepare.py failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
    }
    stagedAssets = walkRelativeFiles(assetsDir);
    stagedSet = new Set(stagedAssets);
  }, 60_000);

  afterAll(() => {
    if (tmpParent) {
      rmSync(tmpParent, { recursive: true, force: true });
    }
  });

  test("stays strictly below Cloudflare Workers 20,000 static asset limit with headroom", () => {
    const servedCount = stagedAssets.filter((rel) => rel !== "_headers").length;
    expect(servedCount).toBeGreaterThan(5_000);
    expect(servedCount).toBeLessThan(CLOUDFLARE_STATIC_ASSET_LIMIT);
    // Individual Yoremoji and Dotto SVGs are excluded (served via fonts/Yoremoji.ttf
    // and fonts/DottoEmoji.ttf), keeping staged assets around ~10,224 — well below the 20,000 cap.
    expect(stagedAssets.length).toBeLessThan(12_000);
  });

  test("stages essential runtime, site, Worker, and smoke-checked files", () => {
    for (const workerFile of [
      "worker.js",
      "package-route.js",
      "range.js",
      "wrangler.toml",
      "large-assets.json",
    ]) {
      expect(existsSync(join(releaseDir, workerFile)), workerFile).toBe(true);
    }

    for (const required of [
      "_headers",
      "version.json",
      "index.html",
      "boot.js",
      "sw.js",
      "emoji.html",
      "research/emoji.html",
      "tracker-check.html",
      "README.md",
      "shell/main.ts",
      "sdk/system/apps.ts",
      "sdk/platform/native/webgl/worker-canvas.ts",
      "apps/help/store.ts",
      "apps/glyphs/store.ts",
      "apps/buzz/buzz-model.ts",
      "apps/beacon/beacon.wap",
      "blog/feed.xml",
      "data/macos-emoji.json",
      "data/UNICODE-LICENSE.txt",
      "fonts/DepartureMono-Regular.woff2",
      "fonts/DottoEmoji.ttf",
      "fonts/Yoremoji.ttf",
      "img/icons/manifest.json",
      "img/icons/yore/yoremoji/emoji-map.json",
      "img/icons/dotto/emoji-map.json",
      "img/icons/dotto/LICENSE",
      "img/icons/pixelarticons/brush.svg",
      "docs/wren/index.md",
      "docs/cross-app-scripting.md",
      "vendor/sucrase/sucrase.mjs",
      "vendor/wren-docs/src/wren_core.c",
      "vendor/wren-docs/LICENSE",
      ".screenshots/claude/tts-system-service-4mfrd4/text-speak-menu.png",
    ]) {
      expect(stagedSet.has(required), `missing required asset: ${required}`).toBe(true);
    }

    const headers = readFileSync(join(assetsDir, "_headers"), "utf8");
    expect(headers).toContain("Cross-Origin-Opener-Policy: same-origin");
    expect(headers).toContain("\n/\n  Cache-Control: public, max-age=0, no-transform\n");
    expect(headers).toContain("\n/emoji\n  Cache-Control: public, max-age=0, no-transform\n");
    expect(headers).toContain(
      "\n/research/emoji\n  Cache-Control: public, max-age=0, no-transform\n",
    );
  });

  test("stages every license file in credits.ts, Help DEV_DOCS, and tracked relative blog links", () => {
    const credits = readFileSync(join(REPO_ROOT, "sdk/system/apps/credits.ts"), "utf8");
    for (const match of credits.matchAll(/["']((?:vendor|img|fonts|data)\/[^"']+)["']/g)) {
      const rel = match[1];
      expect(stagedSet.has(rel), `missing credits license file: ${rel}`).toBe(true);
    }

    const helpStore = readFileSync(join(REPO_ROOT, "apps/help/store.ts"), "utf8");
    for (const match of helpStore.matchAll(/"doc:([^"]+)"/g)) {
      const rel = match[1];
      expect(stagedSet.has(rel), `missing Help DEV_DOCS target: ${rel}`).toBe(true);
    }

    const trackedResult = spawnSync("git", ["ls-files", "-z"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const trackedSet = new Set(trackedResult.stdout.split("\0").filter(Boolean));
    for (const rel of stagedAssets) {
      if (!rel.startsWith("blog/") || !rel.endsWith(".md")) continue;
      const md = readFileSync(join(REPO_ROOT, rel), "utf8");
      for (const match of md.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const rawUrl = match[1];
        if (/^(?:https?:|mailto:|#|data:|javascript:)/i.test(rawUrl)) continue;
        const clean = rawUrl.split("#")[0].split("?")[0];
        if (!clean) continue;
        const resolved = clean.startsWith("/")
          ? clean.slice(1)
          : normalize(join(dirname(rel), clean)).replaceAll("\\", "/");
        if (trackedSet.has(resolved)) {
          expect(stagedSet.has(resolved), `broken blog link in ${rel} -> ${resolved}`).toBe(true);
        }
      }
    }
  });

  test("excludes dev-only directories, tests, fixtures, native desktop roots, and vendor build sources", () => {
    const testPattern =
      /(?:^|\/)(?:__tests__|fixtures)\/|\.(?:test|spec|fixture)\.[^/]+$|_test\.[^/]+$/;

    for (const rel of stagedAssets) {
      expect(rel.startsWith("scripts/"), `unexpected scripts/ file: ${rel}`).toBe(false);
      expect(rel.startsWith("test-fixtures/"), `unexpected test-fixtures/ file: ${rel}`).toBe(
        false,
      );
      expect(rel.startsWith("templates/"), `unexpected templates/ file: ${rel}`).toBe(false);
      expect(rel.startsWith("data/omnia/"), `unexpected data/omnia/ file: ${rel}`).toBe(false);
      expect(
        rel.startsWith("shell/platforms/macos-app/") || rel.startsWith("shell/platforms/ios-app/"),
        `unexpected native platform file: ${rel}`,
      ).toBe(false);
      expect(
        rel.startsWith("sdk/platform/native/yore-native/"),
        `unexpected Rust crate file: ${rel}`,
      ).toBe(false);
      expect(rel.startsWith("sdk/wren/gen/"), `unexpected Wren generator file: ${rel}`).toBe(false);
      expect(rel.startsWith("docs/gecko/"), `unexpected docs/gecko/ file: ${rel}`).toBe(false);
      expect(
        rel.startsWith("research/world-census/") ||
          rel.startsWith("research/macintalk/") ||
          rel.startsWith("research/smb-specs/"),
        `unexpected research/ file: ${rel}`,
      ).toBe(false);
      expect(
        rel.startsWith(".screenshots/baselines/"),
        `unexpected .screenshots/baselines/ file: ${rel}`,
      ).toBe(false);
      expect(
        rel.startsWith("vendor/patches/") || rel.startsWith("vendor/wren-testie/"),
        `unexpected vendor build/test file: ${rel}`,
      ).toBe(false);
      expect(
        rel.startsWith("img/icons/yore/yoremoji/") && rel.endsWith(".svg"),
        `unexpected Yoremoji source SVG: ${rel}`,
      ).toBe(false);
      expect(
        rel.startsWith("img/icons/dotto/") && rel.endsWith(".svg"),
        `unexpected Dotto source SVG: ${rel}`,
      ).toBe(false);
      expect(testPattern.test(rel), `unexpected test/fixture file: ${rel}`).toBe(false);
    }

    expect(stagedSet.has("img/icons/yore/yoremoji/alien_monster.svg")).toBe(false);
    expect(stagedSet.has("img/icons/dotto/hole.svg")).toBe(false);
    expect(stagedSet.has("vendor/build.sh")).toBe(false);
    expect(stagedSet.has("vendor/package.json")).toBe(false);
  });

  test("enforces the Cloudflare static asset ceiling with a clear error", () => {
    const checkDir = join(tmpParent, "limit-check");
    const result = spawnSync(
      "python3",
      [
        "-B",
        "-c",
        [
          "import importlib.util, pathlib",
          `spec = importlib.util.spec_from_file_location("prepare", ${JSON.stringify(PREPARE_PY)})`,
          "mod = importlib.util.module_from_spec(spec)",
          "spec.loader.exec_module(mod)",
          `mod.stage_release(pathlib.Path(${JSON.stringify(checkDir)}), tracked_files=["index.html", "boot.js", "sw.js"], max_static_assets=2)`,
        ].join("\n"),
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("10304");
    expect(result.stderr).toContain("2 files");
  });
});
