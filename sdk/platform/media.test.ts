import { expect, test } from "bun:test";
import { beginAudioMediaSession, bindAudioMedia, createAudioMedia } from "./media.ts";
import type { AudioMediaFactory } from "./media-contract.ts";

test("audio media requires an explicit host in its realm", () => {
  expect(() => createAudioMedia()).toThrow("unavailable");
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("source replacement ignores stale events and late play; session awaits every retired decoder", async () => {
  const peers: {
    emit: Parameters<AudioMediaFactory>[1];
    fail: Parameters<AudioMediaFactory>[2];
    play: ReturnType<typeof deferred>;
    close: ReturnType<typeof deferred>;
    paused: number;
    closed: number;
  }[] = [];
  const unbind = bindAudioMedia((_source, emit, fail) => {
    const p = { emit, fail, play: deferred(), close: deferred(), paused: 0, closed: 0 };
    peers.push(p);
    return {
      currentTime: 2,
      duration: 5,
      play: () => p.play.promise,
      pause() {
        p.paused++;
      },
      seek() {},
      setVolume() {},
      dispose() {
        p.closed++;
        return p.close.promise;
      },
    };
  });
  const end = beginAudioMediaSession();
  const media = createAudioMedia();
  const events: string[] = [];
  media.onEnded(() => events.push("ended"));
  media.onError(() => events.push("error"));
  try {
    media.source("first");
    const play = media.play().catch((error: unknown) => error);
    media.source("second");
    peers[0].emit("ended");
    peers[0].fail(new Error("old"));
    peers[0].play.resolve();
    expect((await play).name).toBe("AbortError");
    expect(events).toEqual([]);
    const pending = media.play().catch((error: unknown) => error);
    media.pause();
    peers[1].play.resolve();
    expect((await pending).name).toBe("AbortError");
    expect(peers[1].paused).toBe(1);
    let ended = false;
    const closing = end().then(() => {
      ended = true;
    });
    await Promise.resolve();
    expect(peers.map((p) => p.closed)).toEqual([1, 1]);
    peers[1].close.resolve();
    await Promise.resolve();
    expect(ended).toBe(false);
    peers[0].close.resolve();
    await closing;
    expect(() => {
      media.source("late");
    }).toThrow("disposed");
  } finally {
    for (const p of peers) p.close.resolve();
    await end();
    unbind();
  }
});

test("reentrant event replacement does not notify remaining listeners for the old source", async () => {
  const emissions: Parameters<AudioMediaFactory>[1][] = [];
  const unbind = bindAudioMedia((_source, emit) => {
    emissions.push(emit);
    return {
      currentTime: 0,
      duration: 0,
      async play() {},
      pause() {},
      seek() {},
      setVolume() {},
      dispose() {},
    };
  });
  const media = createAudioMedia();
  try {
    let called = 0;
    media.onEnded(() => {
      media.source("replacement");
    });
    media.onEnded(() => called++);
    media.source("first");
    emissions[0]("ended");
    expect(called).toBe(0);
    expect(emissions.length).toBe(2);
  } finally {
    await media.dispose();
    unbind();
  }
});

test("cleanup preserves throw undefined and attempts independent owners", async () => {
  let releases = 0;
  const unbind = bindAudioMedia(() => ({
    currentTime: 0,
    duration: 0,
    async play() {},
    pause() {},
    seek() {},
    setVolume() {},
    dispose() {
      releases++;
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/only-throw-error
      throw undefined;
    },
  }));
  const end = beginAudioMediaSession();
  try {
    const a = createAudioMedia(),
      b = createAudioMedia();
    a.source("a");
    b.source("b");
    const failure = await end().catch((error: unknown) => error);
    expect(releases).toBe(2);
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError)) throw new Error("Expected aggregate cleanup failure");
    expect(
      failure.errors.map((error: unknown) =>
        error instanceof AggregateError ? error.errors : error,
      ),
    ).toEqual([[undefined], [undefined]]);
  } finally {
    unbind();
  }
});

test("volume reaches the current source and carries over to the next", async () => {
  const volumes: [string, number][] = [];
  const unbind = bindAudioMedia((source) => ({
    currentTime: 0,
    duration: 0,
    async play() {},
    pause() {},
    seek() {},
    setVolume(volume) {
      volumes.push([source, volume]);
    },
    dispose() {},
  }));
  const media = createAudioMedia();
  try {
    media.source("a");
    media.volume = 0.25;
    media.volume = 4;
    media.source("b");
    expect(volumes).toEqual([
      ["a", 0.25],
      ["a", 1],
    ]);
    media.volume = 0.5;
    media.source("c");
    expect(volumes.slice(2)).toEqual([
      ["b", 0.5],
      ["c", 0.5],
    ]);
    expect(() => (media.volume = Number.NaN)).toThrow(RangeError);
  } finally {
    await media.dispose();
    unbind();
  }
});
