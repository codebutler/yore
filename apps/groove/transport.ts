import { synth, type Synth } from "../../sdk/system/audio.ts";
import { signal } from "../../sdk/std/signal.ts";
import { encodeSong, secondsTick, tickSeconds, tempoMap } from "./midi-file.ts";
import type { Editor } from "./model.ts";

type SongPlayer = Pick<
  Synth,
  "playSong" | "stopSong" | "allNotesOff" | "close" | "position" | "playing" | "onSongFailed"
>;

export function createTransport(editor: Editor, makePlayer: () => Promise<SongPlayer> = synth) {
  const playing = signal(false);
  const busy = signal(false);
  const message = signal("");
  let player: SongPlayer | null = null;
  let pending: Promise<SongPlayer> | null = null;
  let loadingSong: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | null = null;
  let generation = 0;
  let disposed = false;
  const readDisposed = () => disposed;
  function stop() {
    generation++;
    player?.stopSong();
    player?.allNotesOff();
    if (timer) clearInterval(timer);
    timer = null;
    playing.set(false);
    busy.set(false);
    message.set("");
  }
  async function toggle() {
    if (disposed) return;
    if (playing.get() || busy.get()) {
      stop();
      return;
    }
    const token = ++generation;
    busy.set(true);
    message.set("Loading instruments…");
    try {
      if (!player) {
        pending ??= makePlayer();
        const ready = await pending;
        if (readDisposed()) {
          ready.close();
          return;
        }
        player = ready;
        ready.onSongFailed((reason) => {
          if (!playing.get() && !busy.get()) return;
          stop();
          message.set(reason);
        });
      }
      if (token !== generation) return;
      const song = editor.song.get();
      const timing = tempoMap(song);
      const at = editor.cursor.get() >= editor.end.get() ? 0 : editor.cursor.get();
      const ready = player;
      loadingSong = loadingSong
        .catch(() => {})
        .then(async () => {
          if (disposed || token !== generation) return;
          await ready.playSong(encodeSong(song), { fromSeconds: tickSeconds(song, at, timing) });
        });
      await loadingSong;
      if (readDisposed() || token !== generation) return;
      busy.set(false);
      playing.set(true);
      message.set("");
      timer = setInterval(() => {
        if (!player) return;
        const tick = Math.min(editor.end.get(), secondsTick(song, player.position, timing));
        editor.cursor.set(tick);
        const beat = tick / song.ppq;
        if (beat < editor.page.get() || beat >= editor.page.get() + editor.span.get())
          editor.page.set(Math.floor(beat / editor.span.get()) * editor.span.get());
        if (!player.playing) stop();
      }, 80);
    } catch (error) {
      pending = null;
      if (token === generation && !readDisposed()) {
        stop();
        message.set(error instanceof Error ? error.message : String(error));
      }
    }
  }
  function seek(tick: number) {
    const resume = playing.get();
    stop();
    editor.cursor.set(Math.max(0, Math.min(editor.end.get(), tick)));
    if (resume) void toggle();
  }
  return {
    playing,
    busy,
    message,
    toggle,
    stop,
    seek,
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      player?.close();
      player = null;
    },
  };
}
export type Transport = ReturnType<typeof createTransport>;
