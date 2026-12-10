// Browser-shaped WebSocket API used only inside a vendor worker. The desktop
// owns the actual sockets, including virtual sockets backed by a peer room.
interface SocketMessage {
  id: number;
  type: string;
  data?: unknown;
  protocol?: string;
  extensions?: string;
  code?: number;
  reason?: string;
  wasClean?: boolean;
}

function isSocketMessage(value: unknown): value is SocketMessage {
  if (!value || typeof value !== "object") return false;
  const message: Partial<Record<keyof SocketMessage, unknown>> = value;
  return (
    typeof message.id === "number" &&
    typeof message.type === "string" &&
    (message.protocol === undefined || typeof message.protocol === "string") &&
    (message.extensions === undefined || typeof message.extensions === "string") &&
    (message.code === undefined || typeof message.code === "number") &&
    (message.reason === undefined || typeof message.reason === "string") &&
    (message.wasClean === undefined || typeof message.wasClean === "boolean")
  );
}

export function installWorkerWebSockets(port: MessagePort): void {
  let nextId = 0;
  const sockets = new Map<number, WorkerSocket>();
  class WorkerSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    readonly id = ++nextId;
    readonly url: string;
    binaryType: "arraybuffer" | "blob" = "blob";
    bufferedAmount = 0;
    protocol = "";
    extensions = "";
    readyState = 0;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    constructor(url: string | URL, protocols?: string | string[]) {
      super();
      this.url = String(url);
      sockets.set(this.id, this);
      port.postMessage({ type: "open", id: this.id, url: this.url, protocols });
    }
    send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
      if (this.readyState === 0)
        throw new DOMException("Socket is connecting", "InvalidStateError");
      if (this.readyState !== 1) return;
      // Emscripten sends views of shared WASM memory. Copy at send(), before
      // the engine reuses that memory on the next tic.
      const copy = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer
        : data instanceof SharedArrayBuffer
          ? new Uint8Array(data).slice().buffer
          : data;
      port.postMessage({ type: "send", id: this.id, data: copy });
    }
    close(code?: number, reason?: string): void {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      port.postMessage({ type: "close", id: this.id, code, reason });
    }
    receive(message: SocketMessage): void {
      let event: Event;
      if (message.type === "open") {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.protocol = message.protocol ?? "";
        this.extensions = message.extensions ?? "";
        event = new Event("open");
      } else if (message.type === "message") {
        const data =
          message.data instanceof ArrayBuffer && this.binaryType === "blob"
            ? new Blob([message.data])
            : message.data;
        event = new MessageEvent("message", { data });
      } else if (message.type === "close") {
        this.readyState = 3;
        sockets.delete(this.id);
        event = Object.assign(new Event("close"), {
          code: message.code ?? 1000,
          reason: message.reason ?? "",
          wasClean: message.wasClean ?? false,
        });
      } else event = new Event("error");
      this.dispatchEvent(event);
      const handler = this[("on" + event.type) as "onopen"];
      handler?.call(this, event);
    }
  }
  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (isSocketMessage(data)) sockets.get(data.id)?.receive(data);
  };
  port.start();
  globalThis.WebSocket = WorkerSocket as unknown as typeof WebSocket;
}
