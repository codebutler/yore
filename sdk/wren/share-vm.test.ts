// lib/share (sdk/lib/share.wren) and Store.share on the real VM over the
// in-memory YoreLink (test-session.ts): a host and a peer, each a VM of
// its own on one fake network, share a Store's records by id — a remote
// add and edit land in place, a local change is written to the list, and
// undo stays each side's own (F16 § 7.5, § 12.3).

import { afterEach, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";
import { recordSource, type RecordUnit } from "./runtime/record-model.ts";
import { createTestSessionHub } from "./runtime/test-session.ts";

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
afterEach(() => {
  for (const vm of vms.splice(0)) vm.dispose();
});

const PRELUDE = `import "std/signal" for Signal\nimport "lib/store" for Store\nimport "lib/share" for Share\n${recordSource(item)}\n`;

async function boot(hub: ReturnType<typeof createTestSessionHub>, name: string): Promise<TestVM> {
  const vm = await createTestVM({
    stdlib: true,
    hosts: { bindings: [hub.user({ pubkey: name.repeat(32).slice(0, 64), screenName: name })] },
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
