import { expect, test } from "bun:test";
import { probeRelayDelivery } from "./relay-probe.ts";

const event = JSON.stringify(["EVENT", { id: "id-1", kind: 23456 }]);
const makeEvent = async () => event;

class FakeSocket extends EventTarget {
  readyState = 1;
  sent: string[] = [];
  close() {
    this.readyState = 3;
  }
  send(data: string) {
    this.sent.push(data);
  }
  receive(frame: unknown[]) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

test("requires a delivered event, not an open socket or accepted publish", async () => {
  const sockets: FakeSocket[] = [];
  const probe = probeRelayDelivery(
    "wss://relay.example",
    makeEvent,
    () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    100,
  );
  await Bun.sleep(0);
  const [sub, pub] = sockets;
  sub.dispatchEvent(new Event("open"));
  pub.dispatchEvent(new Event("open"));
  sub.receive(["EOSE", "yore-probe"]);
  expect(pub.sent).toContain(event);
  pub.receive(["OK", "id-1", true, ""]);
  sub.receive(["EVENT", "yore-probe", { id: "id-1" }]);
  expect((await probe).result).toBe("delivered");
});

test("classifies rejected events", async () => {
  const sockets: FakeSocket[] = [];
  const probe = probeRelayDelivery(
    "wss://relay.example",
    makeEvent,
    () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    100,
  );
  await Bun.sleep(0);
  sockets[1].receive(["OK", "id-1", false, "rate-limited: slow down"]);
  expect(await probe).toMatchObject({ result: "rejected", reason: "rate-limited: slow down" });
});

test("open sockets with no delivery time out", async () => {
  const result = await probeRelayDelivery(
    "wss://relay.example",
    makeEvent,
    () => new FakeSocket(),
    5,
  );
  expect(result.result).toBe("timeout");
});
