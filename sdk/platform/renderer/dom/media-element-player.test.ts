import { expect, test } from "bun:test";
import { MediaElementPlayer, type MediaPlayerEvent } from "./media-element-player.ts";
import { VideoPlayer } from "../../../gui/internal/widgets/video-player.ts";

function fixture() {
  const events: MediaPlayerEvent[] = [];
  let source: string | null = null,
    loads = 0,
    sets = 0;
  let resolve!: () => void;
  const element = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: Infinity,
    volume: 1,
    playbackRate: 1,
    muted: false,
    getAttribute: () => source,
    removeAttribute: () => {
      source = null;
    },
    load: () => {
      loads++;
    },
    play: () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
    pause: () => {},
  });
  Object.defineProperty(element, "src", {
    set(value: string) {
      source = value;
      sets++;
    },
  });
  const player = new MediaElementPlayer(element as unknown as HTMLMediaElement);
  player.bind(new VideoPlayer().id, (event) => events.push(event));
  return {
    player,
    element,
    events,
    resolve: () => {
      resolve();
    },
    loads: () => loads,
    sets: () => sets,
  };
}

test("media source projection preserves an unchanged live decoder and resets an empty source once", () => {
  const f = fixture();
  f.player.sync({
    mediaSource: "fixture:one",
    mediaVolume: 0.3,
    mediaMuted: true,
    mediaPlaybackRate: 2,
  });
  f.player.sync({ mediaSource: "fixture:one" });
  expect(f.sets()).toBe(1);
  expect(f.element).toMatchObject({ volume: 0.3, muted: true, playbackRate: 2 });
  f.player.sync({ mediaSource: undefined });
  f.player.sync({ mediaSource: undefined });
  expect(f.loads()).toBe(1);
  f.player.dispose();
});

test("media reports native value events and finite clock values", () => {
  const f = fixture();
  f.element.dispatchEvent(new Event("loadedmetadata"));
  f.element.dispatchEvent(new Event("play"));
  f.player.command({ type: "seek", seconds: 5 });
  f.element.dispatchEvent(new Event("pause"));
  expect(f.events.map(({ type, ...event }) => ({ type, ...event }))).toMatchObject([
    { type: "media-loaded" },
    { type: "media-time", currentTime: 0, duration: 0 },
    { type: "media-playing", playing: true },
    { type: "media-time", currentTime: 5, duration: 0 },
    { type: "media-playing", playing: false },
  ]);
  expect(() => {
    f.player.command({ type: "seek", seconds: NaN });
  }).toThrow("Invalid seek time");
  f.player.dispose();
});

test("replaced and disposed players cannot complete stale play requests successfully", async () => {
  const f = fixture();
  f.player.sync({ mediaSource: "fixture:one" });
  f.player.command({ type: "play", requestId: 1 });
  f.player.sync({ mediaSource: "fixture:two" });
  f.resolve();
  await Promise.resolve();
  expect(f.events.at(-1)).toMatchObject({
    type: "media-play-result",
    requestId: 1,
    error: "Playback cancelled",
  });
  f.player.command({ type: "play", requestId: 2 });
  f.player.dispose();
  const count = f.events.length;
  f.resolve();
  await Promise.resolve();
  f.element.dispatchEvent(new Event("play"));
  expect(f.events).toHaveLength(count);
});
