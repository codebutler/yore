import { required as requireFixture } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { firstDeliveredRelay, probeRelayDelivery, type RelayProbeResult } from "./relay-probe.ts";

const event = JSON.stringify(["EVENT", { id: "id-1", kind: 23456 }]);
const makeEvent = () => fixturePromise(() => event);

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

test("background checks record results without overwriting online progress", async () => {
  const finish = new Map<string, (result: RelayProbeResult) => void>();
  const results: string[] = [];
  const progress: number[] = [];
  const first = firstDeliveredRelay(
    ["a", "b", "c"],
    (url) => new Promise((resolve) => finish.set(url, resolve)),
    (url) => results.push(url),
    ({ openCount }) => progress.push(openCount),
  );
  await Bun.sleep(0);
  requireFixture(
    finish.get("a"),
    'relay-probe.test.ts:83: expected finish.get("a")',
  )({ result: "error", ms: 1 });
  await Bun.sleep(0);
  expect(progress).toEqual([0]);
  requireFixture(
    finish.get("b"),
    'relay-probe.test.ts:86: expected finish.get("b")',
  )({ result: "delivered", ms: 2 });
  expect(await first).toBe(true);
  requireFixture(
    finish.get("c"),
    'relay-probe.test.ts:88: expected finish.get("c")',
  )({ result: "timeout", ms: 3 });
  await Bun.sleep(0);
  expect(results).toEqual(["a", "b", "c"]);
  expect(progress).toEqual([0]);
});

test("a throwing progress callback cannot strand an all-failed probe", async () => {
  const result = await firstDeliveredRelay(
    ["a", "b"],
    () => fixturePromise(() => ({ result: "timeout", ms: 1 })),
    () => {},
    () => {
      throw new Error("status view closed");
    },
  );
  expect(result).toBe(false);
});
