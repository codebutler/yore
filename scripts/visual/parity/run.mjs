#!/usr/bin/env bun

// One command for the renderer parity harness: capture the requested
// renderers in turn, then compare them.
//
//   bun run visual:parity -- --url http://127.0.0.1:8100/ --out DIR \
//     [--renderers dom,skia,native] [--scenes all|app-calc,secondary-run] \
//     [--scene-timeout 60] [--timeout SECONDS]
//
// A renderer whose capture already exists in DIR is captured again unless
// --keep lists it (`--keep native` re-diffs against an earlier native run).

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

/** @type {Record<string, string | undefined>} */
const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) args[argv[i]?.replace(/^--/, "")] = argv[i + 1];
if (!args.out)
  throw new Error(
    "Usage: run.mjs --out DIR [--url URL] [--renderers dom,skia,native] [--scenes all|a,b] [--scene-timeout SEC] [--timeout SEC] [--keep native]",
  );

const out = resolve(args.out);
const here = import.meta.dir;
const keep = new Set((args.keep ?? "").split(",").filter(Boolean));
const defaults =
  process.platform === "darwin" && process.arch === "arm64" ? "dom,skia,native" : "dom,skia";
const renderers = (args.renderers ?? defaults).split(",").map((r) => r.trim());
const scenes = args.scenes ?? "all";
/** @type {Partial<Record<string,string>>} */
const DIRS = { dom: "web-dom", skia: "web-skia", native: "native-skia" };
// One deadline for the whole run, shared by every capture; the comparison
// always runs on whatever was captured by then.
const limits = ["--scene-timeout", args["scene-timeout"] ?? "60"];
if (args.timeout) limits.push("--deadline", String(Date.now() + Number(args.timeout) * 1000));

/** @param {string[]} command */
const step = (command) => {
  console.log(`$ ${command.join(" ")}`);
  const result = spawnSync(process.execPath, command, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${String(command[0])} exited ${String(result.status)}`);
};

for (const renderer of renderers) {
  if (!DIRS[renderer]) throw new Error(`unknown renderer: ${renderer} (dom, skia, native)`);
  const dir = join(out, DIRS[renderer]);
  if (keep.has(renderer) && existsSync(join(dir, "manifest.json"))) continue;
  if (renderer === "native")
    step([join(here, "capture-native.ts"), "--out", dir, "--scenes", scenes, ...limits]);
  else {
    if (!args.url)
      throw new Error("--url (a dev-server.py origin) is required for the web renderers");
    step([
      join(here, "capture-web.mjs"),
      "--url",
      args.url,
      "--renderer",
      renderer,
      "--out",
      dir,
      "--scenes",
      scenes,
      ...limits,
    ]);
  }
}
step([join(here, "compare.mjs"), "--dir", out]);
