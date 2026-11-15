import { mkdirSync, readdirSync } from "node:fs";

/** Failed attempts must never inherit a prior executable or success manifest. */
/** @param {string} directory */
export function prepareBuildDirectory(directory) {
  mkdirSync(directory, { recursive: true });
  if (readdirSync(directory).length)
    throw new Error("Build directory must be empty; choose a fresh scratch directory");
}
