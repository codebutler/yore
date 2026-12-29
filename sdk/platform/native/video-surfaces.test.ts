import { afterEach, expect, test } from "bun:test";
import type { AudioMedia } from "../media-contract.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import type { VideoPlayerEvent } from "../renderer/skia-video.ts";
import type { WidgetId } from "../renderer/types.ts";
import type { Film, FilmFormat } from "./film.ts";
import { nativeVideoSurfaces } from "./video-surfaces.ts";

const id = 7 as WidgetId;

/** Ten pictures a second, each there as soon as it is asked for. */
function fakeFilm(format: FilmFormat, pictures = Math.round(format.duration * 10)) {
  let open = false;
  let at = -1; // The one last taken.
  let due: number | null = 0;
  const calls: string[] = [];
  const film: Film = {
    format: () => (open ? format : null),
    take(clock) {
      const wanted = Math.min(pictures - 1, Math.floor(clock * 10 + 1e-6));
      const next = due ?? (wanted > at ? wanted : null);
      due = null;
      if (next === null) return null;
      at = next;
      return { width: 4, height: 2, stride: 16, at: at / 10, pixels: new Uint8Array(32) };
    },
    next: () => (at + 1 < pictures ? (at + 1) / 10 : null),
    over: () => at >= pictures - 1 && due === null,
    seek(seconds) {
      calls.push(`seek ${seconds.toFixed(1)}`);
      due = Math.max(0, Math.min(pictures - 1, Math.floor(seconds * 10 + 1e-6)));
    },
    fit(width, height, cover) {
      calls.push(`fit ${String(width)}x${String(height)}${cover ? " cover" : ""}`);
    },
    close() {
      calls.push("close");
    },
  };
  return { film, calls, open: () => (open = true) };
}

/** Sound that is where the test says. */
function fakeSound(duration: number) {
  const calls: string[] = [];
  let ended = () => {};
  const at = { now: 0 };
  const media: AudioMedia = {
    source: (value) => calls.push(`source ${String(value)}`),
    get currentTime() {
      return at.now;
    },
    duration,
    play: () => {
      calls.push("play");
      return Promise.resolve();
    },
    pause: () => calls.push("pause"),
    seek(seconds) {
      calls.push(`seek ${seconds.toFixed(1)}`);
      at.now = seconds;
    },
    volume: 1,
    playbackRate: 1,
    onLoadedMetadata: () => () => {},
    onTimeUpdate: () => () => {},
    onEnded(handler) {
      ended = handler;
      return () => {};
    },
    onError: () => () => {},
    dispose: () => {
      calls.push("dispose");
      return Promise.resolve();
    },
  };
  return {
    media,
    calls,
    at,
    end: () => {
      ended();
    },
  };
}

const kit = {
  ColorType: {},
  AlphaType: {},
  ColorSpace: {},
  MakeImage: ({ width, height }: { width: number; height: number }) => ({
    width: () => width,
    height: () => height,
    delete() {},
  }),
} as unknown as SkiaApi;

const made: Array<{ dispose(): void }> = [];
afterEach(() => {
  for (const each of made.splice(0)) each.dispose();
});

function player(film: Film, sound?: AudioMedia) {
  const events: VideoPlayerEvent[] = [];
  const clock = { now: 0 };
  let commits = 0;
  const surface = nativeVideoSurfaces(kit, {
    load: (address) =>
      address === "blob:none"
        ? Promise.reject(new Error("It is gone"))
        : Promise.resolve({ film: "/film", sound: address, release: () => Promise.resolve() }),
    open: () => film,
    sound() {
      if (!sound) throw new Error("It has no sound");
      return sound;
    },
    now: () => clock.now,
  })(
    id,
    (event) => events.push(event),
    () => commits++,
  );
  made.push(surface);
  const until = async (done: () => boolean) => {
    for (const end = Date.now() + 10_000; !done() && Date.now() < end; ) await Bun.sleep(2);
    expect(done()).toBe(true);
  };
  /** The next picture, and that it was on the screen. */
  const seen = async () => {
    const before = commits;
    await until(() => commits > before);
    surface.presented(40, 20);
  };
  /** Its first picture, and the same again as large as it is shown. */
  const begun = async () => {
    await seen();
    await seen();
  };
  const play = (requestId: number) => {
    surface.command({ type: "play", requestId });
    return until(() =>
      events.some((e) => e.type === "media-play-result" && e.requestId === requestId),
    );
  };
  return {
    surface,
    events,
    clock,
    until,
    seen,
    begun,
    play,
    commits: () => commits,
    result: (requestId: number) =>
      events.find((e) => e.type === "media-play-result" && e.requestId === requestId),
    playing: () => events.filter((e) => e.type === "media-playing").at(-1)?.playing ?? false,
    time: () => events.filter((e) => e.type === "media-time").at(-1),
  };
}
const HD = { width: 1280, height: 720 };

test("a film shows its first picture before it is played, and one at a time after", async () => {
  const { film, open } = fakeFilm({ ...HD, duration: 1, sound: false });
  const p = player(film);
  p.surface.sync({ mediaSource: "blob:film" });
  expect(p.surface.image()).toBeNull();
  // Asked to play before it is open.
  p.surface.command({ type: "play", requestId: 1 });
  open();
  await p.until(() => p.commits() === 1);
  expect(p.events.filter((e) => e.type === "media-loaded")).toHaveLength(1);
  expect(p.result(1)).toMatchObject({ error: null });
  expect(p.playing()).toBe(true);
  // Not on the screen yet: no other is taken, whatever the time.
  p.clock.now = 500;
  await Bun.sleep(80);
  expect(p.commits()).toBe(1);
  p.surface.presented(40, 20);
  await p.until(() => p.commits() === 2);
});

test("it ends where it ends, and begins again when played after that", async () => {
  const { film, open, calls } = fakeFilm({ ...HD, duration: 1, sound: false });
  open();
  const p = player(film);
  p.surface.sync({ mediaSource: "blob:film" });
  await p.begun();
  await p.play(1);
  p.clock.now = 950;
  await p.seen();
  p.clock.now = 1100;
  await p.until(() => !p.playing());
  expect(p.time()).toMatchObject({ currentTime: 1, duration: 1 });
  calls.length = 0;
  await p.play(2);
  expect(calls).toContain("seek 0.0");
  expect(p.playing()).toBe(true);
});

test("the sound is the clock, until it is over", async () => {
  const { film, open } = fakeFilm({ ...HD, duration: 2, sound: true });
  open();
  const sound = fakeSound(1);
  const p = player(film, sound.media);
  p.surface.sync({ mediaSource: "blob:film", mediaVolume: 0.5, mediaPlaybackRate: 2 });
  await p.begun();
  expect(sound.calls).toEqual(["source blob:film"]);
  expect(sound.media).toMatchObject({ volume: 0.5, playbackRate: 2 });
  p.surface.sync({ mediaSource: "blob:film", mediaMuted: true });
  expect(sound.media).toMatchObject({ volume: 0, playbackRate: 1 });
  await p.play(1);
  // The computer's clock runs ahead of what is heard.
  sound.at.now = 0.3;
  p.clock.now = 900;
  await p.seen();
  p.surface.command({ type: "pause" });
  const paused = p.time();
  expect(paused?.currentTime).toBeCloseTo(0.3, 1);
  await p.play(2);
  sound.at.now = 1;
  p.clock.now = 1600;
  await p.seen();
  sound.end();
  // Silent from here on, and not over.
  p.clock.now = 2300;
  await p.seen();
  const late = p.time();
  await Bun.sleep(300);
  expect(p.playing()).toBe(true);
  expect(late?.type).toBe("media-time");
  expect(p.time()).toMatchObject({ duration: 2 });
});

test("past the end of its sound it goes on silently, and before it with it", async () => {
  const { film, open } = fakeFilm({ ...HD, duration: 10, sound: true });
  open();
  const sound = fakeSound(5);
  const p = player(film, sound.media);
  p.surface.sync({ mediaSource: "blob:film" });
  await p.begun();
  await p.play(1);
  sound.calls.length = 0;
  p.surface.command({ type: "seek", seconds: 7 });
  expect(sound.calls).toEqual(["pause"]);
  await p.seen();
  sound.calls.length = 0;
  p.surface.command({ type: "seek", seconds: 2 });
  await p.until(() => sound.calls.includes("play"));
  expect(sound.calls).toEqual(["seek 2.0", "play"]);
});

test("a film seen again after a while goes on where the clock is", async () => {
  const { film, open, calls } = fakeFilm({ ...HD, duration: 100, sound: false });
  open();
  const p = player(film);
  p.surface.sync({ mediaSource: "blob:film" });
  await p.begun();
  await p.play(1);
  p.clock.now = 200;
  const before = p.commits();
  await p.until(() => p.commits() > before);
  // Behind another window for half a minute.
  p.clock.now = 30_200;
  p.surface.presented(40, 20);
  expect(calls).toContain("seek 30.2");
});

test("pictures are made as large as they are shown, and again when that grows", async () => {
  const { film, open, calls } = fakeFilm({ ...HD, duration: 5, sound: false });
  open();
  const p = player(film);
  p.surface.sync({ mediaSource: "blob:film", mediaFit: "cover" });
  await p.seen();
  expect(calls).toEqual(["fit 40x20 cover", "seek 0.0"]);
  await p.seen();
  calls.length = 0;
  p.surface.presented(20, 10);
  expect(calls).toEqual(["fit 20x10 cover"]);
});

test("a film that cannot be read says why when it is played", async () => {
  const p = player(fakeFilm({ ...HD, duration: 1, sound: false }).film);
  p.surface.sync({ mediaSource: "blob:none" });
  await p.play(1);
  expect(p.result(1)).toMatchObject({ error: "It is gone" });
  expect(p.playing()).toBe(false);
});

test("a film that fails while it is drawn, or moved along, ends alone", async () => {
  for (const end of ["shown", "moved"] as const) {
    const { film, open } = fakeFilm({ ...HD, duration: 100, sound: false });
    open();
    const p = player(film);
    p.surface.sync({ mediaSource: "blob:film" });
    await p.begun();
    await p.play(1);
    p.clock.now = 200;
    const before = p.commits();
    await p.until(() => p.commits() > before);
    const fail = () => {
      throw new Error("The decoder stopped");
    };
    film.seek = fail;
    film.fit = fail;
    p.clock.now = 30_200;
    if (end === "shown") p.surface.presented(80, 40);
    else p.surface.command({ type: "seek", seconds: 3 });
    expect(p.playing()).toBe(false);
    // Its last picture stays, and is shown as often as the window is drawn.
    expect(p.surface.image()).not.toBeNull();
    p.surface.presented(90, 45);
    p.surface.command({ type: "seek", seconds: 4 });
    await p.play(2);
    expect(p.result(2)).toMatchObject({ error: "The decoder stopped" });
  }
});

test("another film takes the place of the first, with nothing left of that", async () => {
  const { film, open, calls } = fakeFilm({ ...HD, duration: 1, sound: true });
  open();
  const sound = fakeSound(1);
  const p = player(film, sound.media);
  p.surface.sync({ mediaSource: "blob:film" });
  await p.seen();
  await p.play(1);
  p.surface.sync({});
  expect(p.surface.image()).toBeNull();
  expect(p.playing()).toBe(false);
  expect(calls).toContain("close");
  expect(sound.calls).toContain("dispose");
  await p.play(2);
  expect(p.result(2)).toMatchObject({ error: "There is no film to play" });
});
