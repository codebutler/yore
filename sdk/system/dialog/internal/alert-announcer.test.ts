import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";
import {
  announceAlert,
  bindAlertAnnouncer,
  reportAnnouncementFailure,
  TALKING_ALERTS_KEY,
  talkingAlertsEnabled,
  type AlertAnnouncer,
} from "./alert-announcer.ts";

function memory(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set(key, value) {
      map.set(key, value);
    },
    delete(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    entries: () => [...map.entries()],
  };
}

let local: KeyValueStorage;
let releaseStorage: () => void;
beforeEach(() => {
  local = memory();
  releaseStorage = bindStorageHost({ local, session: memory(), onLocalChange: () => () => {} });
});
afterEach(() => {
  releaseStorage();
});

test("with Talking Alerts off the announcer is never asked, bound or not", () => {
  expect(talkingAlertsEnabled()).toBe(false);
  expect(() => {
    announceAlert("Saved.", Promise.resolve(), undefined);
  }).not.toThrow();
  const calls: string[] = [];
  const release = bindAlertAnnouncer((message) => {
    calls.push(message);
  });
  try {
    local.set(TALKING_ALERTS_KEY, JSON.stringify({ phraseOn: false, textOn: false }));
    announceAlert("Saved.", Promise.resolve(), undefined);
    expect(calls).toEqual([]);
  } finally {
    release();
  }
});

test("with Talking Alerts on and no announcer bound, the announcement says so", () => {
  local.set(TALKING_ALERTS_KEY, JSON.stringify({ phraseOn: true }));
  expect(() => {
    announceAlert("Saved.", Promise.resolve(), undefined);
  }).toThrow("Talking Alerts is not bound");
});

test("with Talking Alerts on, the bound announcer hears the alert and its lifetime", () => {
  local.set(TALKING_ALERTS_KEY, JSON.stringify({ textOn: true, delaySeconds: 2 }));
  const heard: Parameters<AlertAnnouncer>[] = [];
  const release = bindAlertAnnouncer((...args) => {
    heard.push(args);
  });
  const until = Promise.resolve();
  const signal = new AbortController().signal;
  try {
    announceAlert("Disk full.", until, signal);
    expect(heard).toEqual([["Disk full.", until, signal]]);
    expect(() => bindAlertAnnouncer(() => {})).toThrow("already bound");
  } finally {
    release();
  }
});

test("a damaged Talking Alerts record reads as off", () => {
  local.set(TALKING_ALERTS_KEY, "{not json");
  expect(talkingAlertsEnabled()).toBe(false);
});

test("a missing announcer is reported once per session, again after a new binding", () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    reportAnnouncementFailure(new Error("first"));
    reportAnnouncementFailure(new Error("second"));
    expect(errors).toHaveBeenCalledTimes(1);
    bindAlertAnnouncer(() => {})();
    reportAnnouncementFailure(new Error("third"));
    expect(errors).toHaveBeenCalledTimes(2);
  } finally {
    errors.mockRestore();
  }
});
