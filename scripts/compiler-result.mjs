/** @import { SpawnSyncReturns } from "node:child_process" */
// A filtered diagnostic gate must establish that TypeScript actually ran before
// deciding which source boundary owns its diagnostics.
/** @param {Pick<SpawnSyncReturns<string | Buffer>,"stdout" | "stderr" | "error" | "signal" | "status">} result */
export function compilerFailure(result) {
  const output = `${String(result.stdout || "")}${String(result.stderr || "")}`;
  if (result.error) return `Compiler could not run: ${result.error.message}`;
  if (result.signal) return `Compiler terminated by ${result.signal}`;
  if (result.status === 0) return null;
  if (result.status !== 1 && result.status !== 2) {
    return `Compiler exited unexpectedly (${String(result.status)}):\n${output}`;
  }
  if (!/error TS\d+:/.test(output)) {
    return `Compiler failed without TypeScript diagnostics:\n${output}`;
  }
  if (/error TS(?:6053|5083|18003):/.test(output)) {
    return `Compiler configuration failed:\n${output}`;
  }
  return null;
}
