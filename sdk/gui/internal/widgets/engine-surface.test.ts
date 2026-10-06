import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import {
  provideEngineBusyNotice,
  provideGeckoServices,
  type EngineBusyNotice,
} from "../engine-services.ts";
import type { GeckoSurfaceController } from "../../../platform/renderer/engine-surface-contract.ts";
import { EngineSurface } from "./engine-surface.ts";
import { Window } from "./window.ts";

test("EngineSurface keeps injection identity and lifecycle behind closed commands", () => {
  const renderer = new RecordingRenderer();
  const surface = new EngineSurface("gecko").park();
  surface.mount(renderer, "surf");

  expect(surface.snapshot()).toMatchObject({
    kind: "engine-surface",
    state: { content: { engineSurface: { kind: "gecko", parked: true } } },
  });

  surface.unpark().load({ url: "yore://alice/", pubkey: "abcd" }).reload().back().forward();
  expect(renderer.commands).toEqual([
    {
      type: "engine-surface",
      id: surface.id,
      action: { type: "load", options: { url: "yore://alice/", pubkey: "abcd" } },
    },
    { type: "engine-surface", id: surface.id, action: { type: "reload" } },
    { type: "engine-surface", id: surface.id, action: { type: "back" } },
    { type: "engine-surface", id: surface.id, action: { type: "forward" } },
  ]);
});

test("EngineSurface reports only value-shaped browser chrome events", () => {
  const renderer = new RecordingRenderer();
  const surface = new EngineSurface("gecko");
  const calls: unknown[] = [];
  surface
    .onStatus((message) => calls.push(["status", message]))
    .onLocation(({ location, change }) => calls.push(["location", location, change]))
    .onTitle((title) => calls.push(["title", title]))
    .onNewWindow((url) => calls.push(["window", url]));
  surface.mount(renderer, "surf");

  renderer.emit({ type: "engine-surface-status", id: surface.id, message: "Done" });
  renderer.emit({
    type: "engine-surface-location",
    id: surface.id,
    location: { kind: "http", url: "https://example.com/" },
    change: "navigate",
  });
  renderer.emit({ type: "engine-surface-title", id: surface.id, title: "Example" });
  renderer.emit({
    type: "engine-surface-new-window",
    id: surface.id,
    url: "https://example.com/new",
  });

  expect(calls).toEqual([
    ["status", "Done"],
    ["location", { kind: "http", url: "https://example.com/" }, "navigate"],
    ["title", "Example"],
    ["window", "https://example.com/new"],
  ]);
});

test("EngineSurface's engine can change until it is realized, Tux Racer by default", () => {
  const surface = new EngineSurface();
  expect(surface.getEngine()).toBe("tuxracer");
  surface.engine("classicube");
  expect(surface.getEngine()).toBe("classicube");
  expect(surface.snapshot()).toMatchObject({
    state: { content: { engineSurface: { kind: "classicube", parked: false } } },
  });
});

test("a Gecko surface takes the desktop's Gecko services, asking for its window lazily", () => {
  const owners: (Window | null)[] = [];
  let ask: (() => Window | null) | null = null;
  const services = { zones: () => [] } as unknown as GeckoSurfaceController;
  provideGeckoServices((owner) => {
    ask = owner;
    return services;
  });
  try {
    const surface = new EngineSurface("gecko");
    expect(surface.snapshot().state.content.engineSurface?.controller?.gecko).toBe(services);
    const window = new Window().child(surface);
    owners.push(ask!());
    expect(owners).toEqual([window]);
    // Another engine drops them.
    surface.engine("doom");
    expect(surface.snapshot().state.content.engineSurface?.controller).toBeUndefined();
  } finally {
    provideGeckoServices(null);
  }
});

test("a Gecko surface on a desktop with no Gecko services carries none", () => {
  expect(
    new EngineSurface("gecko").snapshot().state.content.engineSurface?.controller,
  ).toBeUndefined();
});

test("a busy engine reports onBusy and has the desktop tell the user, until the surface goes", () => {
  const notices: EngineBusyNotice[] = [];
  provideEngineBusyNotice((notice) => notices.push(notice));
  try {
    const renderer = new RecordingRenderer();
    const busy: unknown[] = [];
    const surface = new EngineSurface("doom").onBusy((sample) => busy.push(sample));
    surface.mount(renderer, "doom");
    renderer.emit({
      type: "engine-surface-busy",
      id: surface.id,
      engine: "DOOM",
      holder: "ClassiCube",
    });
    expect(busy).toEqual([{ engine: "DOOM", holder: "ClassiCube" }]);
    expect(notices.map(({ engine, holder }) => ({ engine, holder }))).toEqual([
      { engine: "DOOM", holder: "ClassiCube" },
    ]);
    expect(notices[0]!.signal.aborted).toBe(false);
    surface.dispose();
    expect(notices[0]!.signal.aborted).toBe(true);
  } finally {
    provideEngineBusyNotice(null);
  }
});
