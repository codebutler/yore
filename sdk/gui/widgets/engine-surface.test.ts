import { expect, test } from "bun:test";
import type { EngineSurfaceId } from "../../platform/renderer/types.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { EngineSurface } from "./engine-surface.ts";

test("EngineSurface keeps injection identity and lifecycle behind closed commands", () => {
  const renderer = new RecordingRenderer();
  const registration = "engine-surface-test" as EngineSurfaceId;
  const surface = new EngineSurface(registration).park();
  surface.mount(renderer, "surf");

  expect(surface.snapshot()).toMatchObject({
    kind: "engine-surface",
    state: { content: { engineSurface: { registration, parked: true } } },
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
  const surface = new EngineSurface("engine-surface-events" as EngineSurfaceId);
  const calls: unknown[] = [];
  surface
    .onStatus((message) => calls.push(["status", message]))
    .onLocation((location, change) => calls.push(["location", location, change]))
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
