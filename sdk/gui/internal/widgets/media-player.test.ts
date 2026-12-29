import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { bindScreenAwakeHost } from "../../../platform/screen-awake.ts";
import { AudioPlayer } from "./audio-player.ts";
import { VideoPlayer } from "./video-player.ts";

test("media player exposes playback as value commands and events", async () => {
  const renderer = new RecordingRenderer();
  const player = new VideoPlayer().pixelated(false);
  const events: unknown[] = [];
  player
    .onLoaded(() => events.push("loaded"))
    .onTime((currentTime, duration) => events.push(["time", currentTime, duration]))
    .onPlayingChange((playing) => events.push(["playing", playing]));
  widgetKernel(player).mount(renderer, "media-test");

  await player.load("blob:movie");
  const playing = player.play();
  expect(renderer.commands).toEqual([
    {
      type: "media-player",
      id: player.id,
      action: { type: "play", requestId: 1 },
    },
  ]);

  renderer.emit({
    type: "media-play-result",
    id: player.id,
    requestId: 1,
    error: null,
  });
  expect(playing).resolves.toBeUndefined();
  await Promise.resolve();

  renderer.emit({ type: "media-loaded", id: player.id });
  renderer.emit({
    type: "media-time",
    id: player.id,
    currentTime: 12.5,
    duration: 60,
  });
  renderer.emit({ type: "media-playing", id: player.id, playing: true });
  expect(events).toEqual(["loaded", ["time", 12.5, 60], ["playing", true]]);
  expect(player.currentTime()).toBe(12.5);
  expect(player.duration()).toBe(60);
  expect(player.isPlaying()).toBe(true);

  player.seek(30).pause();
  expect(renderer.commands.slice(1)).toEqual([
    { type: "media-player", id: player.id, action: { type: "seek", seconds: 30 } },
    { type: "media-player", id: player.id, action: { type: "pause" } },
  ]);
});

test("media player rejects failed and abandoned play requests", async () => {
  const renderer = new RecordingRenderer();
  const player = new VideoPlayer();
  widgetKernel(player).mount(renderer, "media-test");

  const failed = player.play();
  renderer.emit({
    type: "media-play-result",
    id: player.id,
    requestId: 1,
    error: "playback blocked",
  });
  expect(failed).rejects.toThrow("playback blocked");
  await Promise.resolve();

  const abandoned = player.play();
  player.dispose();
  expect(abandoned).rejects.toThrow("media player disposed");
  await Promise.resolve();
});

test("a film that fills may be smaller than it is", () => {
  const player = new VideoPlayer().widthSizing("fill").heightSizing("fill");
  new Box().flexCol().child(player);
  expect(widgetKernel(player).state.layout.minWidth).toEqual({ unit: "px", value: 0 });
  expect(widgetKernel(player).state.layout.minHeight).toEqual({ unit: "px", value: 0 });
});

test("a film keeps the screen on while it plays, and music does not", () => {
  let held = 0;
  const unbind = bindScreenAwakeHost({
    hold() {
      held++;
      return () => void held--;
    },
  });
  try {
    const renderer = new RecordingRenderer();
    const film = new VideoPlayer();
    const music = new AudioPlayer();
    const box = new Box().child(film).child(music);
    widgetKernel(box).mount(renderer, "media-test");
    const playing = (id: typeof film.id, on: boolean) => {
      renderer.emit({ type: "media-playing", id, playing: on });
      return held;
    };
    expect(playing(music.id, true)).toBe(0);
    expect([playing(film.id, true), playing(film.id, false)]).toEqual([1, 0]);
    expect(playing(film.id, true)).toBe(1);
    box.dispose();
    expect(held).toBe(0);
  } finally {
    unbind();
  }
});
