import { expect, test } from "bun:test";
import { bindSerializationHost } from "../../../platform/serialization.ts";
import { safeJsonable } from "./safe-jsonable.ts";

test("JSON serialization drops host document nodes and keeps portable values", () => {
  const node = { nodeId: 7 };
  expect(safeJsonable({ node, value: 3 })).toEqual({ node, value: 3 });
  const release = bindSerializationHost({ isDocumentNode: (value) => value === node });
  try {
    expect(safeJsonable({ node, value: 3 })).toEqual({ value: 3 });
    expect(safeJsonable([node, "text"])).toEqual([null, "text"]);
    expect(() => bindSerializationHost({ isDocumentNode: () => false })).toThrow("already bound");
  } finally {
    release();
  }
  expect(safeJsonable({ node, value: 3 })).toEqual({ node, value: 3 });
});
