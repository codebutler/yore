#!/usr/bin/env bun
import { z } from "zod";
import { nativeObject, callNativeMethod } from "./native-addon-call.mjs";
import { nativeErrorProperty } from "./helper-phase1-transport.mjs";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

if (!parentPort) throw new Error("Phase-1 worker requires a parent port");
const { addonPath } = z.object({ addonPath: z.string() }).parse(workerData);
const require = createRequire(import.meta.url);
try {
  const addon = nativeObject(require(addonPath), "Native phase-1 addon");
  callNativeMethod(addon, "openPhase1Transport", []);
  parentPort.postMessage({ opened: true });
} catch (error) {
  parentPort.postMessage({
    opened: false,
    code: nativeErrorProperty(error, "code"),
    message: String(nativeErrorProperty(error, "message")),
  });
}
