import { EditorBidiLine } from "./editor-bidi.ts";
import type { EditorBidiRequest, EditorBidiReply } from "./editor-bidi-contract.ts";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; request: EditorBidiRequest }>) => void) | null;
  postMessage(value: EditorBidiReply): void;
};
scope.onmessage = ({ data }) => {
  try {
    const { lines, carets, right } = data.request;
    const prepared = new Map<number, EditorBidiLine>();
    const result = carets.map(({ line, selection, edge, runEdge }) => {
      if (!Number.isInteger(line) || line < 0 || line >= lines.length)
        throw new Error("Invalid bidi logical line");
      let order = prepared.get(line);
      if (!order) {
        const source = lines[line];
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
