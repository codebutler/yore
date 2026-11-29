import { EditorBidiTask } from "../../../../gui/internal/editor-bidi-task.ts";
import { EditorIndentationTask } from "../../../../gui/internal/editor-indentation-task.ts";
import { EditorSyntaxTask } from "../../../../gui/internal/editor-syntax-task.ts";
import { EditorSearchTask } from "../../../../gui/internal/editor-search-task.ts";
import { RichEditingWorker } from "../../../../gui/internal/rich-text/worker-client.ts";
import { hasEditorWorkerFactories } from "../../../../gui/internal/editor-worker-factories.ts";

export function create() {
  let failQuit = false;
  const bidi = new EditorBidiTask();
  const indentation = new EditorIndentationTask();
  const syntax = new EditorSyntaxTask();
  const search = new EditorSearchTask();
  const rich = new RichEditingWorker((href) => href === "yore://fixture");
  return {
    show() {},
    hide() {},
    isVisible: () => false,
    // Intentionally leave the tasks live: the realm owns their final cleanup.
    onQuit() {
      if (failQuit) throw new Error("fixture quit failed");
    },
    throwOnQuit() {
      failQuit = true;
    },
    editorHostsBound: hasEditorWorkerFactories,
    async edit() {
      const movement = await bidi.run({
        lines: [{ text: "abc" }],
        carets: [{ line: 0, selection: { anchor: 0, focus: 0 } }],
        right: true,
      });
      const indentationResult = await indentation.run('{\n"a":1\n}', "json", [
        { anchor: 0, focus: 9 },
      ]);
      const parsed = await syntax.run('{"a":1}', "json");
      const found = await search.run("abc abc", {
        text: "abc",
        replacement: "x",
        caseSensitive: true,
        regexp: false,
        wholeWord: false,
      });
      const snapshot = await rich.open("<p>hello</p>");
      return {
        movement,
        edits: indentationResult.edits.length,
        ranges: parsed.ranges.length,
        matches: found.matches.length,
        text: snapshot.state.text,
      };
    },
  };
}
