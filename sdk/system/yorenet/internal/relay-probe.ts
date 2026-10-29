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

type Socket = Pick<WebSocket, "addEventListener" | "close" | "send" | "readyState">;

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
    const eventId = JSON.parse(event)[1].id as string;
    const kind = JSON.parse(event)[1].kind as number;
    return await new Promise<RelayProbeResult>((resolve) => {
      const finish = (result: RelayProbeResult["result"], reason?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        subscriber?.close();
        publisher?.close();
        resolve({ result, ms: Date.now() - start, ...(reason ? { reason } : {}) });
      };
      timer = setTimeout(() => finish("timeout"), timeoutMs);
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
      const onError = () => finish("error");
      subscriber.addEventListener("error", onError);
      publisher.addEventListener("error", onError);
      subscriber.addEventListener("message", (message: MessageEvent) => {
        try {
          const frame = JSON.parse(String(message.data));
          if (frame[0] === "EOSE") {
            subscriptionReady = true;
            publish();
          } else if (frame[0] === "EVENT" && frame[2]?.id === eventId) {
            finish("delivered");
          } else if (frame[0] === "CLOSED") {
            finish("rejected", String(frame[2] ?? "subscription closed"));
          }
        } catch {}
      });
      publisher.addEventListener("message", (message: MessageEvent) => {
        try {
          const frame = JSON.parse(String(message.data));
          if (frame[0] === "OK" && frame[1] === eventId && frame[2] === false)
            finish("rejected", String(frame[3] ?? "event rejected"));
        } catch {}
      });
    });
  } catch {
    subscriber?.close();
    publisher?.close();
    return { result: "error", ms: Date.now() - start };
  }
}
