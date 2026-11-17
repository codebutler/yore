import { Ghostty } from "../vendors/ghostty-vt.ts";
import { TerminalModel } from "./model.ts";
import type { TerminalInput, TerminalOutput, TerminalGrid } from "./grid.ts";

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ serial: number; input: TerminalInput }>) => void) | null;
  postMessage(event: TerminalOutput, transfer?: Transferable[]): void;
};
let model: TerminalModel | null = null;
let pending: TerminalInput[] = [];
let scheduled = false;
let previous: TerminalGrid | null = null;
let serial = 0;
const emit = (event: TerminalOutput) => {
  scope.postMessage(event);
};
const invalidate = () => {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    if (model) {
      const next = model.snapshot();
      const { lines, images, ...state } = next;
      const grid = { ...state, imageIds: images.map((i) => i.id) };
      const updates = images
        .filter(
          (image) =>
            !previous?.images.some(
              (old) => old.id === image.id && old.generation === image.generation,
            ),
        )
        .map((image) => ({ ...image, pixels: image.pixels.slice() }));
      const changes = lines.flatMap((cells, row) => {
        const before = previous?.lines[row];
        return before &&
          before.length === cells.length &&
          before.every((cell, col) => cell === cells[col])
          ? []
          : [{ row, cells }];
      });
      previous = next;
      scope.postMessage(
        { type: "grid", grid, images: updates, lines: changes, serial },
        updates.map((i) => i.pixels.buffer),
      );
    }
  });
};
scope.onmessage = ({ data: message }) => {
  const data = message.input;
  serial = message.serial;
  if (data.type === "init") {
    void Ghostty.load()
      .then((ghostty) => {
        model = new TerminalModel(ghostty, data, emit, invalidate);
        for (const input of pending) if (input.type !== "init") model.input(input);
        pending = [];
        model.invalidate();
      })
      .catch((error: unknown) => {
        emit({ type: "error", message: String(error) });
      });
  } else if (model) {
    try {
      model.input(data);
      // A grid frame acknowledges all preceding inputs. Operations that do
      // not redraw still need an acknowledgement before a local key may pass
      // them (for example, Enter following a committed text or paste event).
      if (!scheduled) emit({ type: "processed", serial });
    } catch (error) {
      emit({ type: "error", message: String(error) });
    }
  } else pending.push(data);
};
