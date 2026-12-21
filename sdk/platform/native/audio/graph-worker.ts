// The audio graph worker's program in a checkout: tasks are modules of the
// checkout, imported by URL. (A packaged app's build compiles its tasks in
// and serves the same runtime, bun-audio-graph-worker.ts.)
import { serveAudioGraph } from "./graph-worker-runtime.ts";

serveAudioGraph((target, root) => {
  if (!target.href.startsWith(root.href) || !target.pathname.endsWith(".ts"))
    return Promise.reject(new Error("Audio task outside checkout"));
  return import(target.href);
});
