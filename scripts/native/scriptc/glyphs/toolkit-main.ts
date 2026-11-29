import { createToolkit } from "./toolkit.ts";
import { startScriptcApp } from "./runtime.ts";
startScriptcApp("toolkit", createToolkit).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
