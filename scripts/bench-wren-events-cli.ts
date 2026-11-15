// Bun-only wrapper. The runner itself has no process/Bun references and can be
// imported by agent-browser eval in the actual page runtime.
import { runWrenEvents } from "./bench-wren-events.ts";
const which = process.argv[4] ?? "both";
if (!["main", "worker", "both"].includes(which)) throw new Error("Expected main|worker|both");
const parser = process.argv[5];
if (parser !== undefined && parser !== "JSON_.parse" && parser !== "Host.parse")
  throw new Error("Expected JSON_.parse|Host.parse");
console.log(
  JSON.stringify(
    await runWrenEvents({
      parser,
      n: Number(process.argv[2] ?? 1000),
      samples: Number(process.argv[3] ?? 7),
      threads: which === "both" ? ["main", "worker"] : [which as "main" | "worker"],
    }),
    null,
    2,
  ),
);
