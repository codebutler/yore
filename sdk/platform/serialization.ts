// Host-owned values that cannot cross renderer-neutral serialization boundaries.

export interface SerializationHost {
  isDocumentNode(value: object): boolean;
}

let host: SerializationHost | null = null;

export function bindSerializationHost(selected: SerializationHost): () => void {
  if (host) throw new Error("Serialization host is already bound");
  host = selected;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (host === selected) host = null;
  };
}

/** Whether an object belongs to the browser document tree. */
export function isDocumentNode(value: object): boolean {
  return host?.isDocumentNode(value) ?? false;
}
