export const guestMac = "52:54:00:cb:00:03";

export function workerNetDevice(port: MessagePort, mac: Uint8Array) {
  let up = true;
  return {
    mac,
    offload: false,
    attach(kernel: { receiveFrame(frame: Uint8Array): void }) {
      port.onmessage = ({ data }: MessageEvent<Uint8Array | { link: boolean }>) => {
        if (data instanceof Uint8Array) {
          if (up) kernel.receiveFrame(data);
        } else up = data.link;
      };
      port.onmessageerror = () => {
        console.warn("[linux] net worker port messageerror");
      };
    },
    send(frame: Uint8Array) {
      if (!up) return;
      // The SDK slices each outgoing frame from wasm memory before calling send.
      const bytes =
        frame.buffer instanceof ArrayBuffer && frame.byteLength === frame.buffer.byteLength
          ? frame
          : new Uint8Array(frame);
      port.postMessage(bytes, [bytes.buffer as ArrayBuffer]);
    },
    close() {
      port.close();
    },
  };
}

export function pageNetStreams(port: MessagePort) {
  return {
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        port.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
          controller.enqueue(data);
        };
        port.onmessageerror = () => {
          console.warn("[linux] net page port messageerror");
        };
      },
      cancel() {
        port.onmessage = null;
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write(frame) {
        // The LAN can flood this same frame to other ports.
        const bytes = new Uint8Array(frame);
        port.postMessage(bytes, [bytes.buffer]);
      },
    }),
    setLinkUp(up: boolean) {
      port.postMessage({ link: up });
    },
  };
}
