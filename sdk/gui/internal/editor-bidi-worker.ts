import { EditorBidiLine } from "./editor-bidi.ts";
import type { EditorBidiRequest, EditorBidiReply } from "./editor-bidi-contract.ts";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; request: EditorBidiRequest }>) => void) | null;
  postMessage(value: EditorBidiReply): void;
};
scope.onmessage = ({ data }) => {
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
};
