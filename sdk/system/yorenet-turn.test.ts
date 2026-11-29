import { expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../platform/storage-host.ts";
import {
  clearTurnServer,
  getTurnServer,
  setTurnServer,
  validateTurnServer,
} from "./yorenet-turn.ts";

test("TURN preference validates and persists one user-supplied relay", () => {
  const data = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (key) => data.get(key) ?? null,
    set: (key, value) => void data.set(key, value),
    delete: (key) => void data.delete(key),
    clear: () => {
      data.clear();
    },
    entries: (prefix = "") => [...data].filter(([key]) => key.startsWith(prefix)),
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  try {
    const server = {
      urls: "turns:relay.example.com:443?transport=tcp",
      username: "user",
      credential: "secret",
    };
    expect(getTurnServer()).toBeNull();
    expect(setTurnServer(server)).toBeNull();
    expect(getTurnServer()).toEqual(server);
    expect(validateTurnServer({ ...server, urls: "https://example.com" })).not.toBeNull();
    expect(setTurnServer({ ...server, urls: "turn:bad host" })).not.toBeNull();
    expect(getTurnServer()).toEqual(server);
    data.set("yore.yorenet.turnServer", '{"urls":"turn:bad host"}');
    expect(getTurnServer()).toBeNull();
    expect(setTurnServer(server)).toBeNull();
    clearTurnServer();
    expect(getTurnServer()).toBeNull();
  } finally {
    release();
  }
});
