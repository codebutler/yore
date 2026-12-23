// Waits for what comes to a service's listening sockets (listening.ts).
import { acceptNext, isDatagram, receiveNext, type ListeningNews } from "./listening.ts";
import { waitFor } from "./open-files.ts";

const scope = globalThis as unknown as {
  onmessage: ((event: { data: readonly number[] }) => void) | null;
  postMessage(news: ListeningNews): void;
};
/** How long it leaves alone what gave nothing: no more files can be open. */
const PAUSE_MS = 100;
const still = new Int32Array(new SharedArrayBuffer(4));

scope.onmessage = ({ data: sockets }) => {
  const datagrams = new Set(sockets.filter(isDatagram));
  for (;;) {
    let isNew = false;
    for (const socket of waitFor(sockets)) {
      if (datagrams.has(socket)) {
        const got = receiveNext(socket);
        if (got) scope.postMessage({ type: "datagram", socket, ...got });
        isNew ||= !!got;
      } else {
        const got = acceptNext(socket);
        if (got) scope.postMessage({ type: "connection", ...got });
        isNew ||= !!got;
      }
    }
    if (!isNew) Atomics.wait(still, 0, 0, PAUSE_MS);
  }
};
