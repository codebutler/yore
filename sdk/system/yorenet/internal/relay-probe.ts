import { isUnknownArray } from "../../../std/array.ts";

export type RelayProbeResult = {
  result: "delivered" | "rejected" | "error" | "timeout";
  ms: number;
  reason?: string;
};

/** Resolve on the first delivery, while allowing other relay checks to finish
 * for diagnostics. Progress stops as soon as online can be declared. */
export function firstDeliveredRelay(
  urls: readonly string[],
  probe: (url: string) => Promise<RelayProbeResult>,
  onResult: (url: string, result: RelayProbeResult) => void,
  onProgress?: (p: { openCount: number; total: number }) => void,
): Promise<boolean> {
  if (urls.length === 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    let completed = 0;
    let delivered = 0;
    for (const url of urls) {
      const startedAt = Date.now();
      void Promise.resolve()
        .then(() => probe(url))
        .catch(() => ({ result: "error" as const, ms: Date.now() - startedAt }))
        .then((result) => {
          try {
            onResult(url, result);
          } catch {}
          completed++;
          if (result.result === "delivered") delivered++;
          if (done) return;
          if (result.result === "delivered" || completed === urls.length) {
            done = true;
            resolve(result.result === "delivered");
            return;
          }
          try {
            onProgress?.({ openCount: delivered, total: urls.length });
          } catch {}
        });
    }
  });
}

type Socket = Pick<WebSocket, "addEventListener" | "close" | "send" | "readyState"> & {
  /** Drops the connection at once. Bun's sockets have it; a browser's do not. */
  terminate?(): void;
};

const CLOSE_TIMEOUT_MS = 3000;

/** Closes a probe's socket. A relay may never answer the close. A browser gives
 *  up on it, but elsewhere the open socket keeps the process running after the
 *  desktop has quit, so where sockets can be terminated, terminate it. */
function closeSocket(socket: Socket | undefined): void {
  if (!socket) return;
  socket.close();
  if (socket.readyState === 3 || !socket.terminate) return;
  const timer = setTimeout(() => {
    socket.terminate?.();
  }, CLOSE_TIMEOUT_MS);
  socket.addEventListener("close", () => {
    clearTimeout(timer);
  });
}

/** Tests Nostr EVENT delivery through a subscription, not socket OPEN. */
export async function probeRelayDelivery(
  url: string,
  createEvent: (topic: string, content: string) => Promise<string>,
  socketFactory: (url: string) => Socket,
  timeoutMs = 6000,
): Promise<RelayProbeResult> {
  const start = Date.now();
  const topic = `yore-probe-${crypto.randomUUID()}`;
  let subscriber: Socket | undefined;
  let publisher: Socket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let published = false;
  try {
    const event = await createEvent(topic, "probe");
    const envelope: unknown = JSON.parse(event);
    if (!isUnknownArray(envelope)) throw new Error("Invalid relay probe envelope");
    const note = envelope[1];
    if (
      note === null ||
      typeof note !== "object" ||
      !("id" in note) ||
      typeof note.id !== "string" ||
      !("kind" in note) ||
      typeof note.kind !== "number"
    )
      throw new Error("Invalid relay probe event");
    const eventId = note.id;
    const kind = note.kind;
    return await new Promise<RelayProbeResult>((resolve) => {
      const finish = (result: RelayProbeResult["result"], reason?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        closeSocket(subscriber);
        closeSocket(publisher);
        resolve({ result, ms: Date.now() - start, ...(reason ? { reason } : {}) });
      };
      timer = setTimeout(() => {
        finish("timeout");
      }, timeoutMs);
      try {
        subscriber = socketFactory(url);
        publisher = socketFactory(url);
      } catch {
        finish("error");
        return;
      }
      let publisherOpen = publisher.readyState === 1;
      let subscriptionReady = false;
      const publish = () => {
        if (!publisherOpen || !subscriptionReady || published || settled) return;
        published = true;
        publisher?.send(event);
      };
      publisher.addEventListener("open", () => {
        publisherOpen = true;
        publish();
      });
      subscriber.addEventListener("open", () => {
        subscriber?.send(
          JSON.stringify([
            "REQ",
            "yore-probe",
            { kinds: [kind], "#x": [topic], since: Math.floor(Date.now() / 1000) - 5 },
          ]),
        );
      });
      const onError = () => {
        finish("error");
      };
      subscriber.addEventListener("error", onError);
      publisher.addEventListener("error", onError);
      subscriber.addEventListener("message", (message: MessageEvent) => {
        try {
          if (typeof message.data !== "string") return;
          const frame: unknown = JSON.parse(message.data);
          if (!isUnknownArray(frame)) return;
          if (frame[0] === "EOSE") {
            subscriptionReady = true;
            publish();
          } else if (
            frame[0] === "EVENT" &&
            frame[2] !== null &&
            typeof frame[2] === "object" &&
            "id" in frame[2] &&
            frame[2].id === eventId
          ) {
            finish("delivered");
          } else if (frame[0] === "CLOSED") {
            finish("rejected", relayReason(frame[2], "subscription closed"));
          }
        } catch {}
      });
      publisher.addEventListener("message", (message: MessageEvent) => {
        try {
          if (typeof message.data !== "string") return;
          const frame: unknown = JSON.parse(message.data);
          if (!isUnknownArray(frame)) return;
          if (frame[0] === "OK" && frame[1] === eventId && frame[2] === false)
            finish("rejected", relayReason(frame[3], "event rejected"));
        } catch {}
      });
    });
  } catch {
    closeSocket(subscriber);
    closeSocket(publisher);
    return { result: "error", ms: Date.now() - start };
  }
}

function relayReason(value: unknown, fallback: string): string {
  // Preserve the existing display coercion for a remote relay's rejection reason.
  // oxlint-disable-next-line typescript/no-base-to-string
  return String(value ?? fallback);
}
