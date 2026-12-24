import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { fullScreens } from "../full-screen.ts";
import { installScreens } from "../../../platform/screens.ts";
import { shellViewport } from "../../../platform/viewport.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { MediaControls } from "./media-controls.ts";
import { VideoPlayer } from "./video-player.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";

function key(
  renderer: RecordingRenderer,
  id: WidgetId,
  key: string,
  kind: "down" | "up" = "down",
  repeat = false,
) {
  return renderer.emit({
    type: "key",
    id,
    kind,
    key,
    code: key,
    repeat,
    composing: false,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  });
}
function fixture() {
  const renderer = new RecordingRenderer();
  const player = new VideoPlayer().source("test.mp4");
  const controls = new MediaControls(player);
  const root = new Box().children([player, controls]);
  widgetKernel(root).mount(renderer, "media-controls");
  const [play, seek, clock, mute, volume] = controls.childNodes[0].childNodes;
  return { renderer, player, controls, root, play, seek, clock, mute, volume };
}

test("unpaired controls disable seeking and skip Tab until a player is paired", () => {
  const host = recordingEnvironment();
  const before = new Button("Before");
  const controls = new MediaControls();
  const after = new Button("After");
  const root = new Box().children([before, controls, after]);
  host.environment.mount(root);
  const [play, seek] = controls.childNodes[0].childNodes;
  const inputs = host.renderer.mounts[0].inputs;
  const tabFrom = (id: WidgetId) => {
    inputs.observeFocus({ id, focused: true });
    inputs.key({
      kind: "down",
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      location: 0,
      repeat: false,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
      composing: false,
      inText: false,
    });
    return host.renderer.commands.at(-1);
  };
  expect(widgetKernel(seek).state.control.enabled).toBe(false);
  expect(widgetKernel(seek).state.semantics.tabIndex).toBe(-1);
  expect(tabFrom(before.id)).toMatchObject({ type: "focus", id: after.id });

  const player = new VideoPlayer();
  root.child(player);
  controls.player(player);
  expect(widgetKernel(seek).state.control.enabled).toBe(true);
  expect(widgetKernel(seek).state.semantics.tabIndex).toBe(0);
  expect(tabFrom(play.id)).toMatchObject({ type: "focus", id: seek.id });
  host.renderer.emit({ type: "media-time", id: player.id, currentTime: 0, duration: 60 });
  key(host.renderer, seek.id, "ArrowRight");
  expect(host.renderer.commands.at(-1)?.action).toEqual({ type: "seek", seconds: 5 });
  host.environment.dispose();
});

test("controls follow the player's clock and playback; seeking clamps and Space never repeats", async () => {
  const { renderer, player, root, play, seek, clock } = fixture();
  renderer.emit({ type: "media-time", id: player.id, currentTime: 58, duration: 60 });
  renderer.emit({ type: "media-playing", id: player.id, playing: true });
  expect(widgetKernel(play).state.content.text).toBe("Pause");
  expect(widgetKernel(clock).state.content.text).toBe("0:58 / 1:00");
  expect(widgetKernel(seek).state.semantics).toMatchObject({
    valueNow: 58,
    valueMax: 60,
    valueText: "0:58 of 1:00",
  });
  key(renderer, seek.id, "ArrowRight");
  expect(renderer.commands.at(-1)?.action).toEqual({ type: "seek", seconds: 60 });
  key(renderer, seek.id, "Home");
  expect(renderer.commands.at(-1)?.action).toEqual({ type: "seek", seconds: 0 });
  key(renderer, seek.id, " ");
  expect(renderer.commands.at(-1)?.action).toEqual({ type: "pause" });
  const count = renderer.commands.length;
  key(renderer, seek.id, " ", "down", true);
  key(renderer, seek.id, " ", "up");
  expect(renderer.commands.length).toBe(count);
  renderer.emit({ type: "media-playing", id: player.id, playing: false });
  key(renderer, seek.id, " ");
  const request = requiredFixtureValue(
    renderer.commands.at(-1),
    "controls follow the player's clock and playback; seeking clamps and Space never repeats requires renderer.commands.at(-1)",
  );
  if (request.type !== "media-player") throw new Error("Expected media player command");
  expect(request.action.type).toBe("play");
  if (request.action.type !== "play") throw new Error("Expected media play request");
  renderer.emit({
    type: "media-play-result",
    id: player.id,
    requestId: request.action.requestId,
    error: "Unsupported media",
  });
  await Promise.resolve();
  const status = root.childNodes[1].childNodes[1];
  expect(widgetKernel(status).state.semantics.role).toBe("status");
  expect(widgetKernel(status.childNodes[0]).state.content.text).toBe("Unsupported media");
  root.dispose();
});

test("the clock uses hours for both times when the duration reaches one hour", () => {
  const { renderer, player, root, clock, seek } = fixture();
  for (const [currentTime, duration, expected] of [
    [0, 59, "0:00 / 0:59"],
    [61, 3599.9, "1:01 / 59:59"],
    [61, 3600, "0:01:01 / 1:00:00"],
    [3600, 3661, "1:00:00 / 1:01:01"],
    [3661.9, 36000, "1:01:01 / 10:00:00"],
    [61, 120, "1:01 / 2:00"],
  ] as const) {
    renderer.emit({ type: "media-time", id: player.id, currentTime, duration });
    expect(widgetKernel(clock).state.content.text).toBe(expected);
    expect(widgetKernel(seek).state.semantics.valueText).toBe(expected.replace(" / ", " of "));
    expect(widgetKernel(seek).state.semantics.valueNow).toBe(currentTime);
    expect(widgetKernel(seek).state.semantics.valueMax).toBe(duration);
  }
  root.dispose();
});

test("playback failures belong to the current player, source, and attempt", async () => {
  const { renderer, player, controls, root, play } = fixture();
  const status = controls.childNodes[1];
  const error = status.childNodes[0];
  expect(widgetKernel(status).state.semantics.role).toBe("status");
  expect(widgetKernel(status).state.layout.hidden).not.toBe(true);
  const attempt = () => {
    press(renderer, play.id);
    const command = requiredFixtureValue(
      renderer.commands.at(-1),
      "playback failures belong to the current player, source, and attempt requires renderer.commands.at(-1)",
    );
    if (command.type !== "media-player" || command.action.type !== "play")
      throw new Error("Expected media play request");
    return command.action.requestId;
  };
  const reject = async (requestId: number) => {
    renderer.emit({
      type: "media-play-result",
      id: player.id,
      requestId,
      error: "Unsupported media",
    });
    await Promise.resolve();
  };
  await reject(attempt());
  expect(widgetKernel(error).state.content.text).toBe("Unsupported media");
  player.source("next.mp4");
  expect(widgetKernel(error).state.content.text).toBe("");

  const previousSource = attempt();
  player.source("test.mp4");
  player.source("next.mp4");
  await reject(previousSource);
  expect(widgetKernel(error).state.content.text).toBe("");

  const previousAttempt = attempt();
  const currentAttempt = attempt();
  await reject(previousAttempt);
  expect(widgetKernel(error).state.content.text).toBe("");
  await reject(currentAttempt);
  expect(widgetKernel(error).state.content.text).toBe("Unsupported media");

  const previousPlayer = attempt();
  const replacement = new VideoPlayer().source("next.mp4");
  root.child(replacement);
  controls.player(replacement);
  expect(widgetKernel(error).state.content.text).toBe("");
  await reject(previousPlayer);
  expect(widgetKernel(error).state.content.text).toBe("");
  root.dispose();
});

test("volume is retained, clamped, and independently muted; source changes reset transport", () => {
  const { renderer, player, controls, root, seek, volume, mute, clock } = fixture();
  player.volume(0.4).muted(true);
  expect(widgetKernel(volume).state.control.value).toBe("40");
  expect(widgetKernel(mute).state.content.text).toBe("Unmute");
  key(renderer, seek.id, "ArrowUp");
  expect(player.getVolume()).toBeCloseTo(0.45);
  expect(player.isMuted()).toBe(false);
  player.volume(2);
  expect(widgetKernel(player).state.content.mediaVolume).toBe(1);
  player.volume(-2);
  expect(widgetKernel(player).state.content.mediaVolume).toBe(0);
  renderer.emit({ type: "media-time", id: player.id, currentTime: 20, duration: 60 });
  renderer.emit({ type: "media-playing", id: player.id, playing: true });
  player.source(null);
  expect(player.isPlaying()).toBe(false);
  expect(widgetKernel(clock).state.content.text).toBe("0:00 / 0:00");
  expect(widgetKernel(seek).state.semantics.valueMax).toBe(0);
  controls.dispose();
  player.volume(0.8);
  expect(widgetKernel(volume).state.control.value).toBe("0");
  root.dispose();
});

test("speed choices follow the player and save is offered only with an app action", () => {
  const { player, controls, root } = fixture();
  const row = controls.childNodes[0].childNodes;
  const speed = row[5] as Button;
  const save = row[6] as Button;
  expect(save.isVisible()).toBe(false);
  controls.onDownload(() => {});
  expect(save.isVisible()).toBe(true);
  player.playbackRate(1.5);
  expect(widgetKernel(player).state.content.mediaPlaybackRate).toBe(1.5);
  expect(widgetKernel(speed).state.content.text).toBe("1.5×");
  expect(
    speed
      .getMenu()
      ?.items()
      .map((item) => item.isChecked()),
  ).toEqual([false, false, false, false, true, false]);
  player.playbackRate(10);
  expect(player.getPlaybackRate()).toBe(4);
  root.dispose();
});

test("fullscreen adopts the same player and Escape restores layout and releases the overlay", () => {
  const host = recordingEnvironment(800);
  const player = new VideoPlayer().source("test.mp4").maxW(120).maxH(120);
  const controls = new MediaControls(player);
  const root = new Box().children([player, controls]);
  host.environment.mount(root);
  const before = { ...widgetKernel(player).state.layout };
  const button = requiredFixtureValue(
    controls.childNodes[0].childNodes.at(-1),
    "fullscreen adopts the same player and Escape restores layout and releases the overlay requires controls.childNodes[0].childNodes.at(-1)",
  );
  press(host.renderer, button.id);
  expect(host.environment.mountedRoots).toBe(2);
  expect(fullScreens.get()).toHaveLength(1);
  expect(player.parent).not.toBe(root);
  expect(widgetKernel(player).state.layout.maxWidth).toBeUndefined();
  expect(widgetKernel(player).state.layout.maxHeight).toBeUndefined();
  const overlay = requiredFixtureValue(
    requiredFixtureValue(
      player.parent,
      "fullscreen adopts the same player and Escape restores layout and releases the overlay requires player.parent",
    ).parent,
    "fullscreen adopts the same player and Escape restores layout and releases the overlay requires player.parent!.parent",
  );
  const fullControls = overlay.childNodes[1];
  expect(
    widgetKernel(
      requiredFixtureValue(
        fullControls.childNodes[0].childNodes.at(-1),
        "fullscreen adopts the same player and Escape restores layout and releases the overlay requires fullControls.childNodes[0].childNodes.at(-1)",
      ),
    ).state.semantics.label,
  ).toBe("Exit fullscreen");
  host.renderer.emit({ type: "media-time", id: player.id, currentTime: 8, duration: 12 });
  expect(player.currentTime()).toBe(8);
  host.keyboard.dispatch({
    kind: "down",
    key: "Escape",
    code: "Escape",
    keyCode: 27,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    consume() {},
  });
  expect(player.parent).toBe(root);
  expect(widgetKernel(player).state.layout).toEqual(before);
  expect(root.childNodes).toEqual([player, controls]);
  expect(player.currentTime()).toBe(8);
  expect(host.environment.mountedRoots).toBe(1);
  expect(fullScreens.get()).toEqual([]);
  expect(overlay.lifecycle).toBe("disposed");
  // A second presentation exits with its own toggle, rather than nesting.
  press(host.renderer, button.id, 0);
  const second = requiredFixtureValue(
    requiredFixtureValue(
      player.parent,
      "fullscreen adopts the same player and Escape restores layout and releases the overlay requires player.parent",
    ).parent,
    "fullscreen adopts the same player and Escape restores layout and releases the overlay requires player.parent!.parent",
  );
  press(
    host.renderer,
    requiredFixtureValue(
      second.childNodes[1].childNodes[0].childNodes.at(-1),
      "fullscreen adopts the same player and Escape restores layout and releases the overlay requires second.childNodes[1].childNodes[0].childNodes.at(-1)",
    ).id,
  );
  expect(host.environment.mountedRoots).toBe(1);
  host.environment.dispose();
});

test("fullscreen fills the one screen the player is on, and follows it", () => {
  const first = { left: 0, top: 0, width: 1440, height: 900 };
  let second = { left: 1440, top: 0, width: 1024, height: 768 };
  const changes = new Set<() => void>();
  const releases = [
    shellViewport.install({
      read: () => ({ width: second.left + second.width, height: 900 }),
      scrollY: () => 0,
      subscribe: () => () => {},
    }),
    installScreens({
      read: () => [first, second],
      subscribe(listener) {
        changes.add(listener);
        return () => changes.delete(listener);
      },
    }),
  ];
  const host = recordingEnvironment();
  try {
    const player = new VideoPlayer();
    const controls = new MediaControls(player);
    host.environment.mount(new Box().children([player, controls]));
    const command = host.renderer.command.bind(host.renderer);
    host.renderer.command = (tree, request) =>
      request.type === "measure" && request.id === player.id
        ? {
            type: "rect",
            rect: { left: 1600, top: 100, right: 1900, bottom: 300, width: 300, height: 200 },
          }
        : command(tree, request);
    press(
      host.renderer,
      requiredFixtureValue(controls.childNodes[0].childNodes.at(-1), "the full-screen button").id,
    );
    const layer = requiredFixtureValue(player.parent?.parent, "the full-screen layer");
    expect(fullScreens.get()).toEqual([second]);
    expect(widgetKernel(layer).state.layout.inset).toEqual({
      top: 0,
      right: 0,
      bottom: 132,
      left: 1440,
    });
    second = { left: 1440, top: 0, width: 1280, height: 720 };
    for (const change of changes) change();
    expect(fullScreens.get()).toEqual([second]);
    expect(widgetKernel(layer).state.layout.inset?.bottom).toBe(180);
  } finally {
    host.environment.dispose();
    for (const release of releases.reverse()) release();
  }
  expect(fullScreens.get()).toEqual([]);
});

test("disposing the inline owner while fullscreen releases player, controls, and overlay", () => {
  const host = recordingEnvironment();
  const player = new VideoPlayer();
  const controls = new MediaControls(player);
  const root = new Box().children([player, controls]);
  host.environment.mount(root);
  press(
    host.renderer,
    requiredFixtureValue(
      controls.childNodes[0].childNodes.at(-1),
      "disposing the inline owner while fullscreen releases player, controls, and overlay requires controls.childNodes[0].childNodes.at(-1)",
    ).id,
  );
  expect(fullScreens.get()).toHaveLength(1);
  root.dispose();
  expect(player.lifecycle).toBe("disposed");
  expect(fullScreens.get()).toEqual([]);
  expect(host.environment.mountedRoots).toBe(0);
  host.environment.dispose();
});

function press(
  renderer: RecordingRenderer,
  id: WidgetId,
  treeIndex = renderer.mounts.length - 1,
): void {
  renderer.emit(
    {
      type: "press",
      id,
      button: 0,
      clientX: 0,
      clientY: 0,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    },
    renderer.mounts[treeIndex],
  );
}
