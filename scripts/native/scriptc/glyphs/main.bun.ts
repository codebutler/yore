import { create } from "../../../../apps/glyphs/index.ts";
import { startBunApp } from "./runtime.bun.ts";
startBunApp("glyphs", create).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
