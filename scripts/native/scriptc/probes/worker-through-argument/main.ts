// Which shapes of `new Worker(…)` compile under scriptc? Task 2.1's
// `HostWorker` wanted the URL to reach the constructor through a function
// parameter; scriptc resolves worker entries at build time, so this lists
// the forms it accepts. A refused form fails the whole build, so the refused
// ones are kept in comments with the error they give:
//
//   function start(url: URL) { return new Worker(url); }      // SC2020
//   const TABLE = { child: new URL("./child.ts", import.meta.url) };
//   new Worker(TABLE.child);                                  // SC2020
//
// (both: "'this Worker entry point' is part of the standard library types
// but has no scriptc lowering yet", hint "the worker entry must resolve to a
// statically compiled source file").
import { Worker } from "node:worker_threads";

// A const alias of the literal URL.
const CHILD = new URL("./child.ts", import.meta.url);

// A table of factories, one literal `new Worker(new URL(…))` per entry.
const FACTORIES = {
  child: (): Worker => new Worker(new URL("./child.ts", import.meta.url)),
  alternate: (): Worker => new Worker(new URL("./child.ts", import.meta.url)),
};

function startFromTable(id: "child" | "alternate"): Worker {
  return FACTORIES[id]();
}

// A switch keyed by worker id.
function startById(id: "child"): Worker {
  // Keep the id-keyed dispatch shape exercised by this capability probe.
  switch (id) {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Preserve the single-id switch shape exercised by this compiler capability probe.
    case "child":
      return new Worker(new URL("./child.ts", import.meta.url));
  }
}

function ask(label: string, worker: Worker): Promise<void> {
  return new Promise((resolve) => {
    worker.on("message", (message: string) => {
      console.log(`${label}: ${message}`);
      void worker.terminate().then(() => {
        resolve();
      });
    });
    worker.postMessage(label);
  });
}

await ask("literal", new Worker(new URL("./child.ts", import.meta.url)));
await ask("const alias", new Worker(CHILD));
// Runtime selection through an argument: the constructor URLs stay literal.
const ids: ("child" | "alternate")[] = ["child", "alternate"];
for (const id of ids) await ask(`factory table ${id}`, startFromTable(id));
await ask("switch by id", startById("child"));
