function readPersistedList(text: string): readonly unknown[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new TypeError("Persisted store must be a list");
  return parsed;
}
import { required as requireFixture } from "../std/testing/required.ts";
// lib/share (sdk/lib/share.wren) and Store.share on the real VM over the
// in-memory YoreLink (test-session.ts): a host and a peer, each a VM of
// its own on one fake network, share a Store's records by id — a remote
// add and edit land in place, a local change is written to the list, and
// undo stays each side's own (F16 § 7.5, § 12.3).

import { afterEach, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";
import { recordSource, type RecordUnit } from "./runtime/record-model.ts";
import { createTestSessionHub } from "./runtime/test-session.ts";
import { instanceOf, stub } from "./bindings/define.ts";
import { Files } from "./generated/system/files/Files.ts";
import { FileWatch } from "./generated/system/files/FileWatch.ts";

const item: RecordUnit = {
  id: "r_item",
  name: "Item",
  fields: [
    { name: "text", type: "String" },
    { name: "bought", type: "Bool", default: "false" },
  ],
  rules: [],
};

const vms: TestVM[] = [];
afterEach(async () => {
  for (const vm of vms.splice(0)) await vm.dispose();
});

const PRELUDE = `import "std/signal" for Signal\nimport "lib/store" for Store\nimport "lib/share" for Share\n${recordSource(item)}\n`;

/** The Files members Store.persist uses, over an in-memory map. */
function filesIn(files: Map<string, string>) {
  return stub(Files, {
    exists: ({ path }) => files.has(path),
    readText: ({ path }) => {
      const body = files.get(path);
      if (body === undefined) throw new Error(`ENOENT: ${path}`);
      return body;
    },
    writeText: ({ path, text }) => {
      files.set(path, text);
      return { path, id: "v_1", type: "txt", body: text };
    },
    watch: () =>
      instanceOf(FileWatch, {
        props: { active: { get: () => true } },
        methods: { cancel: () => undefined },
      }),
  });
}

async function boot(
  hub: ReturnType<typeof createTestSessionHub>,
  name: string,
  files?: Map<string, string>,
): Promise<TestVM> {
  const user = hub.user({ pubkey: name.repeat(32).slice(0, 64), screenName: name });
  const vm = await createTestVM({
    stdlib: true,
    hosts: { bindings: files ? [user, filesIn(files)] : [user] },
  });
  vms.push(vm);
  await vm.interpret(PRELUDE);
  expect(vm.errors()).toEqual([]);
  return vm;
}

/** Updates cross the fake network on microtasks: let them land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function print(vm: TestVM, source: string): Promise<string> {
  vm.reset();
  await vm.interpret(source);
  expect(vm.errors()).toEqual([]);
  return vm.output().trim();
}

test("a host's Store reaches a peer's by id: adds, edits, removes, order; undo is each side's own", async () => {
  const hub = createTestSessionHub();
  const host = await boot(hub, "a");
  const peer = await boot(hub, "b");
  await host.interpret(`
var share = Share.host("Shopping")
var items = Store.new(Item).share(share, "items")
var milk = items.add(Item.new("Milk"))
var eggs = items.add(Item.new("Eggs"))
`);
  expect(host.errors()).toEqual([]);
  expect(
    await print(
      host,
      `System.print([share.role, share.state.value, share.canEdit.value, items.state.value])`,
    ),
  ).toBe("[host, connected, true, ready]");
  const invite = await print(host, `System.print(share.invite)`);
  expect(invite.startsWith("yorelink:")).toBe(true);
  // The peer joins: its Store is ready once the host is verified (the fake
  // network verifies on a microtask, so by now), holding the host's
  // records with the same ids.
  await peer.interpret(`
var share = Share.join(${JSON.stringify(invite)})
var items = Store.new(Item).share(share, "items")
`);
  expect(peer.errors()).toEqual([]);
  await settle();
  expect(
    await print(peer, `System.print([share.role, share.canEdit.value, items.state.value])`),
  ).toBe("[peer, true, ready]");
  expect(await print(peer, `System.print(items.items.value.map {|i| i.text.value }.toList)`)).toBe(
    "[Milk, Eggs]",
  );
  expect(await print(peer, `System.print(items.ids)`)).toBe(
    await print(host, `System.print(items.ids)`),
  );
  // The peer ticks Milk and adds Bread: the host's records follow, in
  // place (its `milk` is the same object) — and record no step for it.
  await peer.interpret(`
items.items.value[0].bought.set(true)
items.add(Item.new("Bread"))
`);
  expect(peer.errors()).toEqual([]);
  await settle();
  expect(
    await print(
      host,
      `System.print([milk.bought.value, items.items.value.map {|i| i.text.value }.toList])`,
    ),
  ).toBe("[true, [Milk, Eggs, Bread]]");
  expect(
    await print(host, `System.print(items.history.timeline["steps"].map {|s| s["label"] }.toList)`),
  ).toBe("[Add, Add]");
  // The host's undo takes back its own last step (Eggs), never the
  // peer's tick; the peer sees Eggs go.
  await host.interpret(`items.history.undo()`);
  expect(host.errors()).toEqual([]);
  await settle();
  expect(
    await print(
      peer,
      `System.print(items.items.value.map {|i| "%(i.text.value):%(i.bought.value)" }.toList)`,
    ),
  ).toBe("[Milk:true, Bread:false]");
  // A move here is an order there.
  await host.interpret(`items.move(items.items.value[1], 0)`);
  await settle();
  expect(await print(peer, `System.print(items.items.value.map {|i| i.text.value }.toList)`)).toBe(
    "[Bread, Milk]",
  );
  // The peer's undo is its own: Bread was its add.
  await peer.interpret(`items.history.undo()`);
  await settle();
  expect(await print(host, `System.print(items.items.value.map {|i| i.text.value }.toList)`)).toBe(
    "[Milk]",
  );
  expect(await print(host, `System.print(share.memberCount)`)).toBe("2");
});

test("a host that persists seeds its new session from the file instead of emptying it", async () => {
  const hub = createTestSessionHub();
  const files = new Map([
    [
      "/Home/items.json",
      JSON.stringify([
        { id: "m1", text: "Milk", bought: false },
        { id: "e1", text: "Eggs", bought: true },
      ]),
    ],
  ]);
  const host = await boot(hub, "a", files);
  // Persist first, then share: the file's records are the session's.
  await host.interpret(`
var share = Share.host("Shopping")
var items = Store.new(Item).persist("/Home/items.json").share(share, "items")
`);
  expect(host.errors()).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(
    readPersistedList(
      requireFixture(
        files.get("/Home/items.json"),
        'share-vm.test.ts:178: expected files.get("/Home/items.json")',
      ),
    ).length,
  ).toBe(2);
  expect(
    await print(
      host,
      `System.print([items.state.value, items.ids, items.items.value.map {|i| i.text.value }.toList])`,
    ),
  ).toBe("[ready, [m1, e1], [Milk, Eggs]]");
  const peer = await boot(hub, "b");
  await peer.interpret(`
var share = Share.join(${JSON.stringify(await print(host, `System.print(share.invite)`))})
var items = Store.new(Item).share(share, "items")
`);
  await settle();
  expect(peer.errors()).toEqual([]);
  expect(
    await print(
      peer,
      `System.print([items.ids, items.items.value.map {|i| "%(i.text.value):%(i.bought.value)" }.toList])`,
    ),
  ).toBe("[[m1, e1], [Milk:false, Eggs:true]]");
  // Share first, then persist: the loaded records reach the session too.
  const files2 = new Map([["/Home/other.json", JSON.stringify([{ id: "b1", text: "Bread" }])]]);
  const host2 = await boot(hub, "c", files2);
  await host2.interpret(`
var share = Share.host("Bakery")
var items = Store.new(Item).share(share, "items").persist("/Home/other.json")
`);
  expect(host2.errors()).toEqual([]);
  const peer2 = await boot(hub, "d");
  await peer2.interpret(`
var share = Share.join(${JSON.stringify(await print(host2, `System.print(share.invite)`))})
var items = Store.new(Item).share(share, "items")
`);
  await settle();
  expect(
    await print(
      peer2,
      `System.print([items.ids, items.items.value.map {|i| i.text.value }.toList])`,
    ),
  ).toBe("[[b1], [Bread]]");
  // Nothing wrote the file over with an empty list (a save lands 400 ms
  // after a change).
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(
    readPersistedList(
      requireFixture(
        files.get("/Home/items.json"),
        'share-vm.test.ts:221: expected files.get("/Home/items.json")',
      ),
    ).length,
  ).toBe(2);
  expect(
    readPersistedList(
      requireFixture(
        files2.get("/Home/other.json"),
        'share-vm.test.ts:222: expected files2.get("/Home/other.json")',
      ),
    ).length,
  ).toBe(1);
});

test("a Store that joins somebody else's session leaves its own file as it is", async () => {
  const hub = createTestSessionHub();
  const host = await boot(hub, "a");
  await host.interpret(`
var share = Share.host("Shopping")
var items = Store.new(Item).share(share, "items")
items.add(Item.new("Milk"))
`);
  const invite = JSON.stringify(await print(host, `System.print(share.invite)`));
  const mine = JSON.stringify([{ id: "n1", text: "My own note" }]);
  const orders = [
    `.persist("/Home/items.json").share(share, "items")`,
    `.share(share, "items").persist("/Home/items.json")`,
  ];
  for (const [n, order] of orders.entries()) {
    const files = new Map([["/Home/items.json", mine]]);
    const peer = await boot(hub, String(n + 1), files);
    await peer.interpret(`
var ready = []
var share = Share.join(${invite})
var items = Store.new(Item)${order}.onReady { ready.add(true) }
`);
    await settle();
    await peer.interpret(`items.add(Item.new("Bread %(items.items.value.count)"))`);
    expect(peer.errors()).toEqual([]);
    expect(
      await print(
        peer,
        `System.print([ready, items.state.value, items.items.value[0].text.value, items.items.value.any {|i| i.text.value == "My own note" }])`,
      ),
    ).toBe("[[true], ready, Milk, false]");
    // A save would land 400 ms after a change, or as the Store lets go.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await peer.interpret(`items.dispose()`);
    expect(files.get("/Home/items.json")).toBe(mine);
  }
  // What was changed there is the host's.
  expect(await print(host, `System.print(items.items.value.map {|i| i.text.value }.toList)`)).toBe(
    "[Milk, Bread 1, Bread 2]",
  );
});
