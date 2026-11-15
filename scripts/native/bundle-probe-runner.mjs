#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { admitNativeHostAddon } from "./native-host-addon.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let output;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--out" && args[index + 1]) output = resolve(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(output, "Bundle probe requires --out");

const resources = dirname(fileURLToPath(import.meta.url));
const addonPath = resolve(resources, "macos-host.node");
const addon = admitNativeHostAddon(createRequire(import.meta.url)(addonPath));
/** @type {ReturnType<typeof addon.createWindow>|undefined} */
let host;
try {
  host = addon.createWindow({ title: "Yore self-contained bundle probe", width: 420, height: 280 });
  const initialEvents = host.poll();
  const capabilities = host.probeNativeCapabilities();
  const beforeClose = host.status();
  host.requestClose();
  const closeRequestEvents = host.poll();
  assert.ok(closeRequestEvents.some((event) => event.type === "close-request"));
  host.acceptClose();
  const closedEvents = host.poll();
  const beforeDispose = host.status();
  host.dispose();
  const afterDispose = host.status();
  const evidence = {
    schema: 1,
    executable: process.execPath,
    cwd: process.cwd(),
    path: process.env.PATH,
    addonPath,
    bunVersion: process.versions.bun,
    initialEvents,
    capabilities,
    beforeClose,
    closeRequestEvents,
    closedEvents,
    beforeDispose,
    afterDispose,
  };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  host?.dispose();
}
