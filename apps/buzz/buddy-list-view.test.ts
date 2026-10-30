import { expect, test } from "bun:test";
import { signal } from "../../sdk/std/signal.ts";
import { now } from "../../sdk/std/time.ts";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildBuddyListView } from "./buddy-list-view.ts";
import type { BuzzStore } from "./store.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"], clickCount = 1): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 12,
    clientY: 14,
    clickCount,
    bounds: { left: 8, top: 8, right: 88, bottom: 34, width: 80, height: 26 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

test("Buzz buddy list retains roster groups, actions, state, and lifecycle", async () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const selfStatus = signal("available");
  const store = {
    rosterVersion: signal(0),
    buddiesVersion: signal(0),
    identityVersion: signal(0),
    selfStatus,
    me: () => ({ pubkey: "self-key", screenName: "Gordon", profile: "" }),
    shareActivity: () => false,
    shareMeetings: () => true,
    identiconUri: async (pubkey: string) => `data:image/svg+xml,${pubkey}`,
    isBuddy: (pubkey: string) => pubkey !== "alyx-key",
    warnLevelFor: async (pubkey: string) => (pubkey === "alyx-key" ? 20 : 0),
    onlineList: () => [
      {
        pubkey: "alyx-key",
        screenName: "Alyx",
        status: "available",
        nowPlaying: "Vortal Combat",
        meetingUntil: Date.now() + 30 * 60_000,
        meetingLabel: "",
      },
    ],
    roomsList: () => [{ slug: "black-mesa", label: "Black Mesa", isPrivate: false, count: 7 }],
    savedOnline: () => [
      { pubkey: "barney-key", screenName: "Barney", status: "away", playingGame: "Quake" },
    ],
    savedOffline: () => [{ pubkey: "eli-key", screenName: "Eli", status: "offline" }],
  } as unknown as BuzzStore;
  const call =
    (name: string) =>
    (...args: string[]) =>
      calls.push(`${name}:${args.join(":")}`);
  const view = buildBuddyListView(recordingWindow(renderer), {
    store,
    readActivity: () => ({
      music: null,
      game: null,
      meeting: { until: now() + 30 * 60_000, label: null },
    }),
    cb: {
      onSignOff: call("signoff"),
      onOpenPrefs: call("prefs"),
      onOpenIm: call("im"),
      onOpenRoom: call("room"),
      onOpenJoinChat: call("join"),
      onOpenGetInfo: call("info"),
      onWarn: call("warn"),
      onAddBuddy: call("add"),
      onRemoveBuddy: call("remove"),
      onBlock: call("block"),
      onAddToAddressBook: call("address"),
      onScriptsMenu: () => calls.push("scripts"),
      onSetStatus: call("status"),
      onAwayPicked: call("away"),
      onMeetingSharingMenu: () => calls.push("meeting-menu"),
      onBuddyContext: () => calls.push("context"),
    },
  });

  await Promise.resolve();
  const nodes = descendants(view.root);
  expect(renderer.mounts).toHaveLength(1);
  expect(nodes.some((node) => node.state.content.text === "Gordon")).toBe(true);
  expect(nodes.some((node) => node.state.content.text === "Alyx")).toBe(true);
  expect(nodes.some((node) => node.state.content.text === "Vortal Combat")).toBe(true);
  expect(
    nodes.some((node) => String(node.state.content.text).startsWith("In a meeting until")),
  ).toBe(true);
  selfStatus.set("invisible");
  expect(nodes.some((node) => String(node.state.content.text).includes("(not shared)"))).toBe(true);
  selfStatus.set("available");
  expect(nodes.some((node) => node.state.content.text === "Black Mesa")).toBe(true);
  expect(nodes.some((node) => node.state.content.text === "20%")).toBe(true);
  expect(
    nodes.filter((node) => node.kind === "image").every((node) => node.state.content.imageSource),
  ).toBe(true);

  view.showBanner("Welcome back");
  expect(nodes.some((node) => node.state.content.text === "Welcome back")).toBe(true);

  const alyx = nodes.find((node) =>
    node.childNodes.some((child) => child.state.content.text === "Alyx"),
  );
  renderer.emit(press(alyx!.id, 2));
  const status = nodes.find((node) => node.state.paint.recipe === "select");
  renderer.emit({ type: "change", id: status!.id, value: "away", checked: null });
  const join = nodes.find((node) => node.state.content.tooltip === "Join a Chat");
  renderer.emit(press(join!.id));
  expect(calls).toEqual(["im:alyx-key", "away:", "join:"]);
  const prefs = nodes.find((node) => node.state.content.tooltip === "Preferences");
  renderer.emit(press(prefs!.id));
  renderer.emit({ type: "change", id: status!.id, value: "signout", checked: null });
  expect(calls.slice(-2)).toEqual(["prefs:", "signoff:"]);
  expect(nodes.some((node) => node.state.content.tooltip === "Sign Off")).toBe(false);

  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.root.lifecycle).toBe("mounted");
  expect(view.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
