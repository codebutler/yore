import { create } from "../../../../apps/glyphs/index.ts";
import { startScriptcApp } from "./runtime.ts";
startScriptcApp("glyphs", create).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
