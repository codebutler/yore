import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { blankSong } from "./midi-file.ts";
import { createEditor } from "./model.ts";
import { createTransport } from "./transport.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
function fake() {
  return {
    playing: false,
    position: 0,
    closed: 0,
    starts: 0,
    stops: 0,
    fail: (_reason: string) => {},
    onSongFailed(handler: (reason: string) => void) {
      this.fail = handler;
    },
    playSong() {
      return fixturePromise(() => {
        this.starts++;
        this.playing = true;
      });
    },
    stopSong() {
      this.stops++;
      this.playing = false;
    },
    allNotesOff() {},
    close() {
      this.closed++;
      this.playing = false;
    },
  };
}
test("closing during instrument load closes the late player without starting it", async () => {
  const pending = deferred<ReturnType<typeof fake>>();
  const player = fake();
  const editor = createEditor(blankSong(), () => {});
  const transport = createTransport(editor, () => pending.promise);
  const opening = transport.toggle();
  transport.dispose();
  pending.resolve(player);
  await opening;
  expect(player.starts).toBe(0);
  expect(player.closed).toBe(1);
  expect(transport.playing.get()).toBe(false);
});
test("canceling instrument load allows a later play without another player", async () => {
  const pending = deferred<ReturnType<typeof fake>>();
  const player = fake();
  const editor = createEditor(blankSong(), () => {});
  const transport = createTransport(editor, () => pending.promise);
  const first = transport.toggle();
  transport.stop();
  const second = transport.toggle();
  pending.resolve(player);
  await Promise.all([first, second]);
  expect(player.starts).toBe(1);
  expect(transport.playing.get()).toBe(true);
  transport.dispose();
});
test("a canceled song load cannot stop the replacement playback", async () => {
  const gate = deferred<undefined>();
  const entered = deferred<undefined>();
  const player = fake();
  player.playSong = async () => {
    player.starts++;
    if (player.starts === 1) {
      entered.resolve(undefined);
      await gate.promise;
    }
    player.playing = true;
  };
  const editor = createEditor(blankSong(), () => {});
  const transport = createTransport(editor, () => fixturePromise(() => player));
  const first = transport.toggle();
  await entered.promise;
  transport.stop();
  const second = transport.toggle();
  gate.resolve(undefined);
  await Promise.all([first, second]);
  expect(player.starts).toBe(2);
  expect(player.playing).toBe(true);
  expect(transport.playing.get()).toBe(true);
  transport.dispose();
});
test("load failures are visible and can be retried", async () => {
  let attempts = 0;
  const player = fake();
  const editor = createEditor(blankSong(), () => {});
  const transport = createTransport(editor, () => {
    return fixturePromise(() => {
      if (!attempts++) throw new Error("soundfont unavailable");
      return player;
    });
  });
  await transport.toggle();
  expect(transport.message.get()).toBe("soundfont unavailable");
  expect(transport.busy.get()).toBe(false);
  await transport.toggle();
  expect(transport.playing.get()).toBe(true);
  transport.dispose();
});

test("a song that stops by itself says why, until the next Play", async () => {
  const player = fake();
  const editor = createEditor(blankSong(), () => {});
  const transport = createTransport(editor, () => Promise.resolve(player));
  await transport.toggle();
  player.playing = false;
  player.fail("No sound output.");
  expect(transport.playing.get()).toBe(false);
  expect(transport.message.get()).toBe("No sound output.");
  await transport.toggle();
  expect(transport.message.get()).toBe("");
  transport.dispose();
});
