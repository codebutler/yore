// MessagePort transport for engines whose network policy lives on the desktop.
// A dedicated channel keeps socket traffic independent of engine messages.
/** The socket an engine worker opens, as its host supplies it. */
export type WorkerSocket = Pick<
  WebSocket,
  "binaryType" | "protocol" | "extensions" | "addEventListener" | "send" | "close"
>;
type Request =
  | { type: "open"; id: number; url: string; protocols?: string | string[] }
  | { type: "send"; id: number; data: string | ArrayBuffer | ArrayBufferView<ArrayBuffer> | Blob }
  | { type: "close"; id: number; code?: number; reason?: string };
export function serveWorkerWebSockets(
  port: MessagePort,
  create: (url: string, protocols?: string | string[]) => WorkerSocket,
): () => void {
  const sockets = new Map<number, WorkerSocket>();
  let closed = false;
  const send = (message: object) => {
    if (!closed) port.postMessage(message);
  };
  port.onmessage = ({ data: request }: MessageEvent<Request>) => {
    try {
      if (request.type === "open") {
        const socket = create(request.url, request.protocols);
        sockets.set(request.id, socket);
        socket.binaryType = "arraybuffer";
        socket.addEventListener("open", () => {
          send({
            type: "open",
            id: request.id,
            protocol: socket.protocol,
            extensions: socket.extensions,
          });
        });
        socket.addEventListener("message", (event: MessageEvent<string | ArrayBuffer>) => {
          send({ type: "message", id: request.id, data: event.data });
        });
        socket.addEventListener("error", () => {
          send({ type: "error", id: request.id });
        });
        socket.addEventListener("close", (event) => {
          sockets.delete(request.id);
          send({
            type: "close",
            id: request.id,
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
          });
        });
      } else if (request.type === "send") sockets.get(request.id)?.send(request.data);
      else sockets.get(request.id)?.close(request.code, request.reason);
    } catch {
      send({ type: "error", id: request.id });
      send({ type: "close", id: request.id, code: 1006, reason: "", wasClean: false });
      const socket = sockets.get(request.id);
      sockets.delete(request.id);
      socket?.close();
    }
  };
  port.start();
  return () => {
    closed = true;
    port.close();
    for (const socket of sockets.values()) socket.close();
    sockets.clear();
  };
}
