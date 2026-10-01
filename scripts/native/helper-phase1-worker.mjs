#!/usr/bin/env bun
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const require = createRequire(import.meta.url);
try {
  const addon = require(workerData.addonPath);
  addon.openPhase1Transport();
  parentPort.postMessage({ opened: true });
} catch (error) {
  parentPort.postMessage({ opened: false, code: error?.code, message: String(error?.message) });
}
