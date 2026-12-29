import { expect, test } from "bun:test";
import { chooseComputers } from "./one-of-a-key.ts";
import { HEARTBEAT_MS } from "./protocol.ts";

const at = (peerId: string, ts: number, pubkey = "key") => ({ peerId, pubkey, ts });
const peers = (all: readonly { peerId: string }[]) => all.map((one) => one.peerId);

test("two computers of one key: it stays the one it was, whoever was heard last", () => {
  const chosen = new Map([["key", "laptop"]]);
  expect(peers(chooseComputers([at("laptop", 100), at("desk", 9000)], chosen))).toEqual(["laptop"]);
  expect(peers(chooseComputers([at("desk", 9000), at("laptop", 10_000)], chosen))).toEqual([
    "laptop",
  ]);
});

test("one that is gone, or missed its heartbeat, gives way", () => {
  const chosen = new Map([["key", "laptop"]]);
  expect(peers(chooseComputers([at("desk", 1)], chosen))).toEqual(["desk"]);
  const later = 100 + HEARTBEAT_MS * 2;
  expect(peers(chooseComputers([at("laptop", 100), at("desk", later)], chosen))).toEqual(["desk"]);
});

test("without a choice the one heard last is taken, and every key has one", () => {
  const all = [at("a", 1), at("b", 2), at("c", 1, "other")];
  expect(peers(chooseComputers(all, new Map())).sort()).toEqual(["b", "c"]);
});
