export type RelayProbeResult = {
  result: "delivered" | "rejected" | "error" | "timeout";
  ms: number;
  reason?: string;
};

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
