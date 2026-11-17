// HTTP receiver on the same virtual loopback that the embedded Gecko sees.
import { listen } from "/sdk/net/socket.ts";

const encoder = new TextEncoder();
/** @param {Uint8Array} bytes */
const headerEnd = (bytes) => {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10)
      return i + 4;
  }
  return -1;
};

export function startUploadReceiver(port = 18959) {
  const listener = listen(port, { label: "Gecko upload probe" });
  const receiver = {
    port,
    request: null,
    error: null,
    close: () => {
      listener.close();
    },
  };
  listener.onConnection(({ connection }) => {
    let received = new Uint8Array(0);
    let finished = false;
    connection.onData(({ bytes }) => {
      if (finished) return;
      const next = new Uint8Array(received.length + bytes.length);
      next.set(received);
      next.set(bytes, received.length);
      received = next;
      const end = headerEnd(received);
      if (end < 0) return;
      const headers = new TextDecoder().decode(received.subarray(0, end));
      const match = headers.match(/\r\ncontent-length:\s*(\d+)/i);
      if (!match) {
        receiver.error = `Missing Content-Length: ${headers}`;
        finished = true;
        connection.close();
        return;
      }
      const length = Number(match[1]);
      if (received.length - end < length) return;
      finished = true;
      receiver.request = { headers, body: Array.from(received.subarray(end, end + length)) };
      connection.send(
        encoder.encode(
          'HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}',
        ),
      );
      setTimeout(() => {
        connection.close();
      }, 100);
    });
    connection.onClose(() => {
      if (!finished) receiver.error = "Upload connection closed before the request completed";
    });
  });
  return receiver;
}
