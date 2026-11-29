import { expect, test } from "bun:test";
import { createModuleWorker } from "../../platform/make-worker.ts";
import type { EditorBidiRequest, EditorBidiReply } from "./editor-bidi-contract.ts";

test("bidi worker handles multiple carets, visual edges and explicit failures", async () => {
  const worker = createModuleWorker(new URL("./editor-bidi-worker.ts", import.meta.url));
  let id = 0;
  const run = (request: EditorBidiRequest) =>
    new Promise<EditorBidiReply>((resolve, reject) => {
      const expected = ++id;
      worker.onmessage = ({ data }: MessageEvent<EditorBidiReply>) => {
        if (data.id !== expected) reject(new Error("Unexpected bidi result identity"));
        else resolve(data);
      };
      worker.onerror = (event) => {
        // Preserve the native worker error identity received by this boundary.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(event.error ?? new Error(event.message));
      };
      worker.postMessage({ id: expected, request });
    });
  try {
    const result = await run({
      lines: [{ text: "abc אבג xyz" }, { text: "e\u0301👨‍👩‍👧‍👦" }],
      carets: [
        { line: 0, selection: { anchor: 4, focus: 4 } },
        { line: 0, selection: { anchor: 6, focus: 6 } },
        { line: 1, selection: { anchor: 0, focus: 0 } },
        { line: 0, selection: { anchor: 11, focus: 11 } },
      ],
      right: true,
    });
    expect(result).toEqual({
      id: 1,
      ok: true,
      result: [
        { anchor: 6, focus: 6, bidi: { level: 1, association: 1 } },
        { anchor: 5, focus: 5, bidi: { level: 1, association: 1 } },
        { anchor: 2, focus: 2, bidi: { level: 0, association: -1 } },
        null,
      ],
    });
    const invalid = await run({
      lines: [],
      carets: [{ line: 0, selection: { anchor: 0, focus: 0 } }],
      right: true,
    });
    expect(invalid.id).toBe(2);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error).toMatchObject({ message: "Invalid bidi logical line" });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    try {
      const large = await run({
        lines: [{ text: "abc אבג 123 ".repeat(100000) }],
        carets: [{ line: 0, selection: { anchor: 4, focus: 4 } }],
        right: true,
      });
      expect(large.ok).toBe(true);
      expect(ticks).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
    }
  } finally {
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    await worker.terminate();
  }
});
