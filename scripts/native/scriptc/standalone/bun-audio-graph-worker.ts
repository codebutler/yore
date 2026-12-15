// A Bun-built packaged app's audio graph worker (build-app.ts bundles it as
// the entry of sdk/platform/native/audio/graph-worker.ts, so the URL the
// native audio tasks start it by names it): the same graph runtime, with the
// audio tasks the app can start compiled in (audio-tasks.ts). An executable
// runs no code from disk, so the task a URL names is looked up by its path
// under the packaged resource root.
import { serveAudioGraph } from "../../../../sdk/platform/native/audio/graph-worker-runtime.ts";
import { modulePath } from "./painter-program-path.ts";

/** Serves the graph worker over `tasks`: each audio-task module the app can
 *  start, by its repo-relative path. */
export function servePackagedAudioGraph(
  tasks: Readonly<Record<string, () => Promise<unknown>>>,
): void {
  // Looked up in a Map: a path an object answers by inheritance
  // (`constructor`) is no task.
  const compiled = new Map(Object.entries(tasks));
  serveAudioGraph((target, root) => {
    const load = target.href.startsWith(root.href)
      ? compiled.get(modulePath(target.href.slice(root.href.length)))
      : undefined;
    if (!load)
      return Promise.reject(
        new Error(`The audio task ${target.href} is not compiled into this app`),
      );
    return load();
  });
}
