#!/usr/bin/env bun
// Uses the caller's single agent-browser session and existing server.
// bun scripts/renderer/measure-terminal.mjs <session> <url>
import { spawnSync } from "node:child_process";
import { measureTerminal } from "./terminal-benchmark.ts";
const [session, url] = process.argv.slice(2);
if (!session || !url)
  throw Error("Usage: bun scripts/renderer/measure-terminal.mjs <session> <url>");
/** @param {string[]} args
 * @param {string} [input] */
function browser(args, input) {
  const result = spawnSync("bunx", ["agent-browser", "--session", session, ...args], {
    encoding: "utf8",
    input,
  });
  if (result.status !== 0) throw Error(result.stderr || result.stdout);
  return result.stdout;
}
browser(["open", url]);
process.stdout.write(
  browser(
    ["eval", "--stdin"],
    `(async () => { await import("/shell/main.ts"); return (${measureTerminal.toString()})(); })()`,
  ),
);
