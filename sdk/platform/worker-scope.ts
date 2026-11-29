/** Worker-side protocol, independent of browser events and Node parent ports. */
export interface WorkerScope<In, Out> {
  postMessage(message: Out, transfer?: readonly ArrayBuffer[]): void;
  onMessage(listener: (message: In) => void): () => void;
}
