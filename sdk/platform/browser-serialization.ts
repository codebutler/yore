import type { SerializationHost } from "./serialization.ts";

/** Browser document objects must not cross the shared JSON boundary. */
export const browserSerialization: SerializationHost = {
  isDocumentNode(value) {
    return value instanceof Node;
  },
};
