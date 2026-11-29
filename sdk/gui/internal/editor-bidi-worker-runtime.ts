import { EditorBidiLine } from "./editor-bidi.ts";
import type { EditorBidiInput } from "./editor-worker-contract.ts";
import type { EditorBidiReply } from "./editor-bidi-contract.ts";
import type { WorkerScope } from "../../platform/worker-scope.ts";

export function serveEditorBidi(scope: WorkerScope<EditorBidiInput, EditorBidiReply>): () => void {
  return scope.onMessage((data) => {
    try {
      const { lines, carets, right } = data.request;
      if (data.request.runsForLine !== undefined) {
        const line = data.request.runsForLine;
        if (!Number.isInteger(line) || line < 0 || line >= lines.length || carets.length)
          throw new Error("Invalid bidi run query");
        const source = lines[line];
        if (!source) throw new Error("Missing bidi logical line");
        const result = new EditorBidiLine(source.text, source.direction).runs();
        scope.postMessage({ id: data.id, ok: true, result });
        return;
      }
      const prepared = new Map<number, EditorBidiLine>();
      const result = carets.map(({ line, selection, edge, runEdge }) => {
        if (!Number.isInteger(line) || line < 0 || line >= lines.length)
          throw new Error("Invalid bidi logical line");
        let order = prepared.get(line);
        if (!order) {
          const source = lines[line];
          if (!source) throw new Error("Missing bidi logical line");
          order = new EditorBidiLine(source.text, source.direction);
          prepared.set(line, order);
        }
        return runEdge
          ? order.runEdge(selection.focus, runEdge.end, runEdge.association)
          : edge
            ? order.edge(edge === "right")
            : order.move(selection, right);
      });
      scope.postMessage({ id: data.id, ok: true, result });
    } catch (error) {
      scope.postMessage({ id: data.id, ok: false, error });
    }
  });
}
