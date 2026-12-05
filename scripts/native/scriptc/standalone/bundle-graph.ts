// What the standalone graph tests read from a Bun.build metafile: each
// input's size and imports, and the chain that reaches a file.

export interface Input {
  readonly bytes: number;
  readonly imports: readonly { readonly path: string; readonly kind: string }[];
}

/** The import chain from `entry` to `target`, shortest first. */
export function chainTo(inputs: Record<string, Input>, entry: string, target: string): string {
  const previous = new Map<string, { from: string; kind: string }>();
  const queue = [entry];
  const seen = new Set(queue);
  while (queue.length) {
    const file = queue.shift() ?? "";
    for (const edge of inputs[file]?.imports ?? []) {
      if (!inputs[edge.path] || seen.has(edge.path)) continue;
      seen.add(edge.path);
      previous.set(edge.path, { from: file, kind: edge.kind });
      queue.push(edge.path);
    }
  }
  const chain = [target];
  for (let step = previous.get(target); step; step = previous.get(step.from))
    chain.unshift(`${step.from} ${step.kind === "dynamic-import" ? "~import()~>" : "->"}`);
  return chain.join("\n    ");
}
