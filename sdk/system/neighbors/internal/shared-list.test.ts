import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  bindIdentityPersistence,
  type IdentityPersistence,
} from "../../identity/internal/identity-persistence.ts";
import { bindVfsFolders } from "../../testing/internal/folders.ts";
import type { NetFsIdentity } from "../identity.ts";
import { listedShares } from "./shared-list.ts";

let releaseFolders = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

async function listedIn(record: NetFsIdentity | null): Promise<string[]> {
  const never = () => Promise.reject(new Error("only the list is asked for"));
  const persistence: IdentityPersistence = {
    getIdentity: never,
    setIdentity: never,
    writeNeighborIdentity: never,
    readNeighborIdentity: () => Promise.resolve(record),
  };
  const release = bindIdentityPersistence(persistence);
  try {
    return await listedShares();
  } finally {
    release();
  }
}

test("the list is read without the user's keys, and whether sharing is on or not", async () => {
  const record = { pubkey: "", hostname: "desk", sharingEnabled: false };
  const sharedPaths = ["/Pictures", "Pictures/", "/Home/Documents/Work", "/", "/../etc"];
  expect(await listedIn({ ...record, sharedPaths })).toEqual([
    "/Home/Pictures",
    "/Home/Documents/Work",
  ]);
  expect(await listedIn(null)).toEqual([]);
});
