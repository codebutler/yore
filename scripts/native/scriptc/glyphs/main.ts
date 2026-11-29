// scriptc supplies these host globals when it compiles the entry; keep the
// standalone source check independent of Node and DOM ambient declarations.
declare const console: { error(...values: unknown[]): void };
declare const process: { exitCode: number };
import { create } from "../../../../apps/glyphs/index.ts";
import { startScriptcApp } from "./runtime.ts";
startScriptcApp("glyphs", create).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
