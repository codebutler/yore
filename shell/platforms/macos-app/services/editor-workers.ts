// The editors' workers: a rich text document and its history (Page, a
// slide's text, a letter), and a code editor's colouring, indentation and
// Find. Bun starts each by its URL; in a Bun-built package that URL names the
// program the build compiled in
// (scripts/native/scriptc/standalone/module-workers.ts). Given to an app
// whose code reaches an editor; its workers end, and their teardown is
// awaited, when it quits. The run-direction worker is not here: every
// package has it from its launcher.

import { webWorker } from "../../../../sdk/platform/web-worker.ts";
import {
  editorIndentationWorkers,
  editorSearchWorkers,
  editorSyntaxWorkers,
  richEditingWorkers,
} from "../../../../sdk/gui/internal/editor-worker-factories.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindEditorWorkers: SingleAppBinding = () => {
  const releases: (() => Promise<void>)[] = [];
  // A preloaded test host owns its worker factories for the whole realm
  // (scripts/test-preload.js), as speech-synthesis.ts allows.
  // Each worker starts where the build can read its program.
  if (!editorIndentationWorkers.bound())
    releases.push(
      editorIndentationWorkers.bind(() =>
        webWorker(
          new Worker(
            new URL("../../../../sdk/gui/internal/editor-indentation-worker.ts", import.meta.url),
            { type: "module" },
          ),
        ),
      ),
    );
  if (!editorSyntaxWorkers.bound())
    releases.push(
      editorSyntaxWorkers.bind(() =>
        webWorker(
          new Worker(
            new URL("../../../../sdk/gui/internal/editor-syntax-worker.ts", import.meta.url),
            { type: "module" },
          ),
        ),
      ),
    );
  if (!editorSearchWorkers.bound())
    releases.push(
      editorSearchWorkers.bind(() =>
        webWorker(
          new Worker(
            new URL("../../../../sdk/gui/internal/editor-search-worker.ts", import.meta.url),
            { type: "module" },
          ),
        ),
      ),
    );
  if (!richEditingWorkers.bound())
    releases.push(
      richEditingWorkers.bind(() =>
        webWorker(
          new Worker(new URL("../../../../sdk/gui/internal/rich-text/worker.ts", import.meta.url), {
            type: "module",
          }),
        ),
      ),
    );
  return async () => {
    await Promise.all(releases.map((release) => release()));
  };
};
export default bindEditorWorkers;
