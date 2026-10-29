import { expect, test } from "bun:test";
import { createRelayObserver, type RelaySocket } from "./relay-observer.ts";

class FakeSocket extends EventTarget {
  readyState = 1;
  adds = 0;
  removes = 0;
  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.adds++;
    super.addEventListener(...args);
  }
  override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    this.removes++;
    super.removeEventListener(...args);
  }
  receive(frame: unknown[]) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 6000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("relay observer did not poll in time");
    await Bun.sleep(50);
  }
}

test("relay frame listeners exist only with the flag and follow replacement sockets", async () => {
  const url = "wss://relay.example";
  let socket = new FakeSocket();
  let flag = false;
  let flagChecks = 0;
  const logs: string[] = [];
  const observer = createRelayObserver(
    () => ({ [url]: socket as unknown as RelaySocket }),
    () => {
      flagChecks++;
      return flag;
    },
    (event) => logs.push(event),
  );
  try {
    observer.observe();
    expect(socket.adds).toBe(0);
    socket.receive(["EVENT", "sub", {}]);
    expect(logs).toEqual([]);

    flag = true;
    observer.observe();
    expect(socket.adds).toBe(4);
    const checks = flagChecks;
    socket.receive(["EVENT", "sub", {}]);
    expect(flagChecks).toBe(checks); // no storage read per frame
    expect(observer.dump()[url]?.events).toBe(1);

    const old = socket;
    socket = new FakeSocket();
    await waitFor(() => socket.adds === 4); // reconnect without a room join
    expect(old.removes).toBe(4);
    expect(socket.adds).toBe(4);
    old.receive(["EVENT", "sub", {}]);
    socket.receive(["EVENT", "sub", {}]);
    expect(observer.dump()[url]?.events).toBe(2);

    flag = false;
    await waitFor(() => socket.removes === 4);
    expect(socket.removes).toBe(4);
    socket.receive(["EVENT", "sub", {}]);
    expect(observer.dump()[url]?.events).toBe(2);
  } finally {
    observer.stop();
  }
}, 15000);
