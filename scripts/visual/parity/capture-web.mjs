#!/usr/bin/env bun

// Capture every parity scene in a browser, with the DOM renderer or the
// browser Skia renderer (`--renderer skia` adds `?renderer=skia`). Each scene
// reloads the page, runs scenes.ts in the page to open it and report window
// rects, takes ONE whole-desktop screenshot and crops each window out of it.
//
//   bun scripts/visual/parity/capture-web.mjs --url http://127.0.0.1:8100/ \
//     --renderer dom|skia --out DIR [--scenes app-calc,secondary-run|all] \
//     [--scene-timeout 60] [--timeout SECONDS]

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { initScript } from "../init-script.mjs";
import { cropPng, deviceRect, dominantShare, readPng, writePng } from "./images.mjs";
import { z } from "zod";
import { parityManifestSchema, paritySceneSchema, paritySceneSpecSchema } from "./manifest.mjs";
/** @import * as ZodTypes from "zod" */
import { sceneSeed } from "./scenes.ts";

const WIDTH = 1280;
const HEIGHT = 800;
const SCALE = 2;
const ARGS = [
  "--no-sandbox",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  `--force-device-scale-factor=${String(SCALE)}`,
].join(",");
const TIMEOUT_MS = 60_000;

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string | undefined>} */
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    if (!key || argv.at(i + 1) === undefined)
      throw new Error(`bad argument near ${String(argv[i])}`);
    args[key] = argv[i + 1];
  }
  if (!args.url || !args.out || !["dom", "skia"].includes(args.renderer))
    throw new Error(
      "Usage: capture-web.mjs --url URL --renderer dom|skia --out DIR [--scenes all|a,b] [--scene-timeout SEC] [--timeout SEC] [--user NAME] [--session ID]",
    );
  return args;
}

const root = resolve(import.meta.dir, "../../..");
const cli = join(root, "node_modules", ".bin", "agent-browser");

/** When the whole run must stop: `--deadline` (epoch ms, from run.mjs) or
 * `--timeout` seconds from now; no limit when neither is given. */
/** @param {Record<string,string|undefined>} args */
function runDeadline(args) {
  if (args.deadline) return Number(args.deadline);
  if (args.timeout) return Date.now() + Number(args.timeout) * 1000;
  return Infinity;
}

/** @param {ZodTypes.infer<typeof paritySceneSpecSchema>} scene */
const skipped = (scene) => ({
  name: scene.name,
  mode: scene.mode,
  status: "skipped",
  windows: [],
  volatile: Boolean(scene.volatile),
  error: "the run's --timeout passed before this scene started",
});

/** @param {string} message @param {boolean} optional */
function failure(message, optional) {
  if (optional) return null;
  throw new Error(message);
}

/** @param {string} session */
function makeRunner(session) {
  /** @param {string[]} args @param {{optional?:boolean,timeout?:number}} [options] */
  const run = (args, { optional = false, timeout = TIMEOUT_MS } = {}) => {
    const result = spawnSync(cli, ["--session", session, ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout,
    });
    if (result.status === 0) return result.stdout.trim();
    let detail = (result.stderr || result.stdout || `exit ${String(result.status)}`).trim();
    if (result.status === null) detail = `timed out after ${String(timeout / 1000)}s`;
    // An eval that threw in the page: keep the page's own error, not the CLI's envelope.
    try {
      const parsed = /** @type {unknown} */ (JSON.parse(detail));
      const page =
        parsed !== null && typeof parsed === "object" && "error" in parsed
          ? parsed.error
          : undefined;
      if (typeof page === "string")
        return failure(page.replace(/^Evaluation error: /, ""), optional);
    } catch {}
    return failure(`agent-browser ${String(args[0])} failed: ${detail.slice(0, 2000)}`, optional);
  };
  /** @param {string} expression @param {{optional?:boolean,timeout?:number}} [options] @returns {unknown} */
  const evaluate = (expression, options) => {
    const raw = run(["--json", "eval", expression], options);
    if (raw == null) return null;
    /** @type {unknown} */
    let value = JSON.parse(raw);
    for (let i = 0; i < 4 && value && typeof value === "object"; i++) {
      if (Object.hasOwn(value, "data") && "data" in value) value = value.data;
      else if (Object.hasOwn(value, "result") && "result" in value) value = value.result;
      else break;
    }
    if (typeof value === "string") {
      try {
        return JSON.parse(value);
      } catch {}
    }
    return value;
  };
  return { run, evaluate };
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROBE = "/scripts/visual/parity/scenes.ts";

const FREEZE = `(() => {
  const text = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
  const add = (root) => {
    const style = document.createElement("style");
    style.textContent = text;
    (root.head || root).append(style);
  };
  add(document);
  const visit = (root) => {
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) { add(el.shadowRoot); visit(el.shadowRoot); }
  };
  visit(document);
  return true;
})()`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // --scene-timeout bounds one scene (boot, launch, settle, capture);
  // --timeout bounds the whole run: scenes not started by then are skipped.
  const sceneMs = Number(args["scene-timeout"] ?? 60) * 1000;
  const deadline = runDeadline(args);
  const renderer = args.renderer;
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  const session =
    args.session ||
    spawnSync(
      cli,
      [
        "session",
        "id",
        "--scope",
        "worktree",
        "--prefix",
        `parity-${String(renderer)}-${String(process.pid)}`,
      ],
      {
        cwd: root,
        encoding: "utf8",
      },
    ).stdout.trim();
  const runner = makeRunner(session);
  const temp = mkdtempSync(join(tmpdir(), "pc-parity-"));
  const initPath = join(temp, "init.js");
  writeFileSync(initPath, initScript());

  const url = new URL(args.url);
  url.searchParams.set("user", args.user || "Eric");
  url.searchParams.set("saver", "0");
  url.searchParams.set("welcome", "0");
  if (renderer === "skia") url.searchParams.set("renderer", "skia");
  else url.searchParams.delete("renderer");

  // A run of chosen scenes updates an earlier capture in place.
  const manifestPath = join(out, "manifest.json");
  const earlier =
    args.scenes && args.scenes !== "all" && existsSync(manifestPath)
      ? parityManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")))
      : null;
  /** @type {ZodTypes.infer<typeof parityManifestSchema>} */
  const manifest = earlier ?? {
    schemaVersion: 1,
    renderer: renderer === "dom" ? "web-dom" : "web-skia",
    backend: "chromium swiftshader",
    viewport: { width: WIDTH, height: HEIGHT },
    scale: null,
    scenes: {},
  };

  const boot = async () => {
    runner.run(["open", url.href]);
    const bootBy = Date.now() + sceneMs;
    for (;;) {
      if (Date.now() > bootBy)
        throw new Error(`desktop did not boot within ${String(sceneMs / 1000)}s`);
      const ready = runner.evaluate(
        `(async()=>{try{const d=await import("/sdk/platform/display.ts");return d.controlBounds("yore-taskbar")!==null&&(!document.fonts||document.fonts.status==="loaded")}catch{return false}})()`,
        { optional: true },
      );
      if (ready === true) break;
      await sleep(100);
    }
    runner.evaluate(
      `(async()=>{const i=await import("/sdk/system/neighbors/identity.ts");await i.setHostname("VISUAL-PC");return true})()`,
      { optional: true },
    );
    await sleep(500);
  };

  try {
    runner.run(["--args", ARGS, "--init-script", initPath, "open", "about:blank"]);
    runner.run(["set", "viewport", String(WIDTH), String(HEIGHT), String(SCALE)]);
    runner.run(["set", "media", "light", "reduced-motion"]);
    await boot();
    const catalog = z
      .array(paritySceneSpecSchema)
      .parse(
        runner.evaluate(`(async()=>(await import(${JSON.stringify(PROBE)})).sceneCatalog())()`),
      );
    const wanted =
      !args.scenes || args.scenes === "all"
        ? null
        : new Set(args.scenes.split(",").map((s) => s.trim()));
    const scenes = catalog.filter((scene) => !wanted || wanted.has(scene.name));
    if (wanted)
      for (const name of wanted)
        if (!catalog.some((scene) => scene.name === name))
          console.warn(`unknown scene skipped: ${name}`);

    for (const [index, scene] of scenes.entries()) {
      if (Date.now() > deadline) {
        manifest.scenes[scene.name] = skipped(scene);
        continue;
      }
      process.stdout.write(
        `[${manifest.renderer}] ${String(index + 1)}/${String(scenes.length)} ${scene.name} … `,
      );
      /** @type {ZodTypes.infer<typeof paritySceneSchema>} */
      let record;
      try {
        if (index > 0) await boot();
        runner.evaluate(
          `(()=>{globalThis.__pcVisualPageErrors?.splice(0);globalThis.__pcVisualReseed?.(${String(sceneSeed(scene.name))});return true})()`,
        );
        const result = paritySceneSchema.parse(
          runner.evaluate(
            `(async()=>(await import(${JSON.stringify(PROBE)})).runScene(${JSON.stringify(scene.name)}))()`,
            { timeout: sceneMs },
          ),
        );
        if (renderer === "dom") runner.evaluate(FREEZE, { optional: true });
        await sleep(150);
        const desktopFile = `${scene.name}__desktop.png`;
        runner.run(["screenshot", join(out, desktopFile)]);
        const desktop = readPng(readFileSync(join(out, desktopFile)));
        const scale = desktop.width / WIDTH;
        manifest.scale ??= scale;
        if (scale !== manifest.scale) throw new Error(`capture scale changed: ${String(scale)}`);
        const windows = result.windows.map((win) => {
          const rect = deviceRect(win.frame, scale, desktop);
          const crop = cropPng(desktop, rect);
          const file = `${win.key}.png`;
          writeFileSync(join(out, file), writePng(crop));
          return { ...win, file, deviceRect: rect, suspect: dominantShare(crop) > 0.97 };
        });
        const pageErrors = z.array(z.string()).parse(
          runner.evaluate(`(()=>globalThis.__pcVisualPageErrors?.splice(0)??[])()`, {
            optional: true,
          }) ?? [],
        );
        record = { ...result, windows, desktop: desktopFile, pageErrors };
      } catch (error) {
        record = {
          name: scene.name,
          mode: scene.mode,
          status: "error",
          windows: [],
          volatile: Boolean(scene.volatile),
          error: error instanceof Error ? error.message : String(error),
        };
      }
      manifest.scenes[scene.name] = record;
      console.log(
        record.status === "ok"
          ? `${String(record.windows.length)} window(s)`
          : `${record.status}${record.error ? `: ${String(record.error.split("\n")[0])}` : ""}`,
      );
      writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    }
  } finally {
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    runner.run(["close"], { optional: true });
    rmSync(temp, { recursive: true, force: true });
  }
}

await main();
