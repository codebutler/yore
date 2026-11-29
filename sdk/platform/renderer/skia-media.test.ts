import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// An AudioPlayer on the Skia renderer, with real CanvasKit and a fake audio
// host: the player's source, gain and speed reach the host's audio media, the
// transport plays, pauses and seeks it, its clock comes back as the widget's
// events, and unmounting retires it. A VideoPlayer is refused at admission.

import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { AudioPlayer } from "../../gui/internal/widgets/audio-player.ts";
import { VideoPlayer } from "../../gui/internal/widgets/video-player.ts";
import { bindAudioMedia, createAudioMedia } from "../media.ts";
import type { MediaEvent } from "../media-contract.ts";
import { admitSkiaSnapshots } from "./skia-capability-admission.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

interface FakePeer {
  source: string;
  volume: number;
  rate: number;
  playing: boolean;
  time: number;
  disposed: boolean;
  emit: (event: MediaEvent) => void;
}

let release: (() => void) | null = null;
afterEach(() => {
  release?.();
  release = null;
});

function audioHost() {
  const peers: FakePeer[] = [];
  release = bindAudioMedia((source, emit) => {
    const peer: FakePeer = {
      source,
      volume: 1,
      rate: 1,
      playing: false,
      time: 0,
      disposed: false,
      emit,
    };
    peers.push(peer);
    return {
      get currentTime() {
        return peer.time;
      },
      duration: 10,
      play() {
        return fixturePromise(() => {
          peer.playing = true;
        });
      },
      pause() {
        peer.playing = false;
      },
      seek(seconds) {
        peer.time = seconds;
      },
      setVolume(value) {
        peer.volume = value;
      },
      setPlaybackRate(value) {
        peer.rate = value;
      },
      dispose() {
        peer.disposed = true;
      },
    };
  });
  return peers;
}

function mount(player: AudioPlayer) {
  const root = new Box().flow("column").w(100).h(100).child(player);
  const surface = requireFixture(
      kit.MakeSurface(100, 100),
      "skia-media.test.ts:83: expected kit.MakeSurface(100, 100)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    colorScheme: "light",
    scale: 1,
    audioMedia: createAudioMedia,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    mounted.flush();
  };
  return {
    mounted,
    settle,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("an AudioPlayer plays through the host's audio media on Skia", async () => {
  const peers = audioHost();
  const player = new AudioPlayer().source("blob:one").volume(0.5).playbackRate(1.5);
  const loaded: number[] = [];
  player.onLoaded(() => loaded.push(1));
  const app = mount(player);
  try {
    await app.settle();
    expect(peers.length).toBe(1);
    expect(peers[0]).toMatchObject({ source: "blob:one", volume: 0.5, rate: 1.5 });

    peers[0].emit("metadata");
    await app.settle();
    expect(loaded.length).toBe(1);
    expect(player.duration()).toBe(10);

    await player.play();
    expect(peers[0].playing).toBe(true);
    await app.settle();
    expect(player.isPlaying()).toBe(true);

    peers[0].time = 3;
    peers[0].emit("time");
    await app.settle();
    expect(player.currentTime()).toBe(3);

    player.seek(7);
    await app.settle();
    expect(peers[0].time).toBe(7);
    expect(player.currentTime()).toBe(7);

    player.muted(true);
    app.mounted.flush();
    expect(peers[0].volume).toBe(0);

    player.pause();
    await app.settle();
    expect(peers[0].playing).toBe(false);
    expect(player.isPlaying()).toBe(false);

    // A new source retires the old one; speed and gain carry over.
    player.muted(false).source("blob:two");
    await app.settle();
    expect(peers[0].disposed).toBe(true);
    expect(peers[1]).toMatchObject({ source: "blob:two", volume: 0.5, rate: 1.5 });
  } finally {
    app.dispose();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(
    requireFixture(peers.at(-1), "skia-media.test.ts:171: expected peers.at(-1)").disposed,
  ).toBe(true);
});

test("Skia admits an AudioPlayer and refuses a VideoPlayer by its surface", () => {
  expect(admitSkiaSnapshots([new AudioPlayer().snapshot()], "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });
  const video = admitSkiaSnapshots([new VideoPlayer().snapshot()], "initial-snapshot");
  expect(video.type === "rejected" && video.issue.required).toBe("media-player-surface");
});
