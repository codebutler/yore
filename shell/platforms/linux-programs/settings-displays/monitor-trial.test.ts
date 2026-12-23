import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../../../sdk/platform/storage-host.ts";
import {
  monitorChoices,
  publishMonitors,
  setMonitorChoices,
} from "../../../../sdk/system/monitors.ts";
import { monitorTrial } from "./monitor-trial.ts";

let release: () => void;
beforeEach(() => {
  const data = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (key) => data.get(key) ?? null,
    set: (key, value) => void data.set(key, value),
    delete: (key) => void data.delete(key),
    clear: () => {
      data.clear();
    },
    entries: () => [...data],
  };
  release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  const mode = { width: 1440, height: 900, refresh: 60_000 };
  publishMonitors([
    {
      name: "A",
      label: "A",
      enabled: true,
      modes: [mode],
      mode,
      x: 0,
      y: 0,
      ...mode,
      scale: 1,
      rotation: 0,
    },
  ]);
  setMonitorChoices({ A: { scale: 1 } });
});
afterEach(() => {
  release();
});

test("a kept change stays and a refused one goes back", async () => {
  await monitorTrial(() => Promise.resolve(true))("A", { scale: 2 });
  expect(monitorChoices()["A"]?.scale).toBe(2);
  await monitorTrial(() => Promise.resolve(false))("A", { scale: 3 });
  expect(monitorChoices()["A"]?.scale).toBe(2);
});

test("a change nobody answers goes back by itself", async () => {
  const done = monitorTrial(() => new Promise(() => {}), 5)("A", { scale: 3 });
  expect(monitorChoices()["A"]?.scale).toBe(3);
  await done;
  expect(monitorChoices()).toEqual({ A: { scale: 1 } });
});

test("a second change before the first is kept goes back to before both", async () => {
  const answers: Array<(kept: boolean) => void> = [];
  const attempt = monitorTrial(() => new Promise((resolve) => answers.push(resolve)));
  const first = attempt("A", { scale: 2 });
  const second = attempt("A", { scale: 3 });
  await first;
  expect(monitorChoices()["A"]?.scale).toBe(3);
  answers[1]?.(false);
  await second;
  expect(monitorChoices()).toEqual({ A: { scale: 1 } });
});
