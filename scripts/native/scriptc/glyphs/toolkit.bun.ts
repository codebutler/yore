import { createToolkit } from "./toolkit.ts";
import { startBunApp } from "./runtime.bun.ts";
startBunApp("toolkit", createToolkit).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
