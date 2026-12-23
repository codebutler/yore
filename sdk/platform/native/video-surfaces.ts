// Video on a native host: a film's pictures (film.ts), drawn by the Skia
// renderer in time with its sound, which the host's audio media plays. The
// sound is the clock; a film without any goes by the computer's.
//
// One picture is with the renderer at a time. The next is taken once that one
// was on the screen, so a film nobody sees draws nothing, and goes on in the
// right place when it is seen again. Its sound never stops for that.
//
// `localStorage["yore.media.frameDebug"]="1"` says what came of each film
// (`[video]`).

import type { AudioMedia } from "../media-contract.ts";
import { debugFlag } from "../perf-debug.ts";
import type { MediaPlayerAction } from "../renderer/media-player-contract.ts";
import type { SkiaApi, SkiaImage } from "../renderer/skia-api.ts";
import type {
  SkiaVideoFactory,
  SkiaVideoSurface,
  VideoPlayerEvent,
} from "../renderer/skia-video.ts";
import type { ContentState, WidgetId } from "../renderer/types.ts";
import type { Film, FilmFormat, FilmPicture, FilmSource, LoadedFilm } from "./film.ts";

export interface VideoHost {
  load(address: string, signal: AbortSignal): Promise<LoadedFilm>;
  open(source: FilmSource): Film;
  /** A player for the film's sound. */
  sound(): AudioMedia;
  /** Milliseconds that only go forward. */
  readonly now?: () => number;
}

/** How often a player says where it is. */
const BEAT_MS = 250;
/** How soon a film that is opened, or was sent elsewhere, is asked again. */
const SOON_MS = 8;
/** The longest wait for the next picture. */
const LONG_MS = 50;
/** Unseen for so long, it goes to where the clock is instead of after it. */
const PARKED_MS = 1000;
/** The sound says where it is in steps: up to so many seconds are evened out. */
const STEP = 0.1;
/** What is left of a sound that is not worth starting it for. */
const SOUND_END = 0.05;

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const isAbort = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

class NativeVideo implements SkiaVideoSurface {
  readonly #kit: SkiaApi;
  readonly #host: VideoHost;
  readonly #id: WidgetId;
  readonly #emit: (event: VideoPlayerEvent) => void;
  readonly #commit: () => void;
  readonly #now: () => number;

  #source: string | null = null;
  #content: ContentState = {};
  #load: AbortController | null = null;
  #loaded: LoadedFilm | null = null;
  #film: Film | null = null;
  #format: FilmFormat | null = null;
  #failure: string | null = null;

  #sound: AudioMedia | null = null;
  #soundOver = false;

  // The clock: `#at` was the time at `#since`.
  #at = 0;
  #since = 0;
  #rate = 1;
  #playing = false;
  #ended = false;
  /** Raised by whatever makes a start that is still under way void. */
  #turn = 0;
  /** Asked to play before the film was open. */
  #waiting: number[] = [];

  #image: SkiaImage | null = null;
  #shownAt = 0;
  /** The picture was not on the screen yet, since then. */
  #owed: number | null = null;
  /** A picture is due whatever the clock says. */
  #wanted = false;
  #box = { width: 0, height: 0 };
  #timer: ReturnType<typeof setTimeout> | null = null;
  #beat: ReturnType<typeof setInterval> | null = null;
  #pictures = 0;

  constructor(
    kit: SkiaApi,
    host: VideoHost,
    id: WidgetId,
    emit: (event: VideoPlayerEvent) => void,
    commit: () => void,
  ) {
    this.#kit = kit;
    this.#host = host;
    this.#id = id;
    this.#emit = emit;
    this.#commit = commit;
    this.#now = host.now ?? (() => performance.now());
  }

  sync(content: ContentState): void {
    this.#content = content;
    const rate = content.mediaPlaybackRate ?? 1;
    if (rate !== this.#rate) {
      this.#time();
      this.#rate = rate;
    }
    this.#tune();
    const source = content.mediaSource ?? null;
    if (source === this.#source) return;
    this.#close();
    this.#source = source;
    this.#say();
    if (source !== null) void this.#open(source);
  }

  command(action: MediaPlayerAction): void {
    if (action.type === "play") this.#play(action.requestId);
    else if (action.type === "pause") this.#pause();
    else this.#seek(action.seconds);
  }

  image(): SkiaImage | null {
    return this.#image;
  }

  /** Called while the window is drawn: what goes wrong here is the film's end,
   *  not the renderer's. */
  presented(width: number, height: number): void {
    const film = this.#film;
    if (!film || this.#failure !== null) return;
    this.#guard(() => {
      this.#seen(film, width, height);
    });
  }

  #seen(film: Film, width: number, height: number): void {
    if (width >= 1 && height >= 1) this.#size(film, width, height);
    if (this.#owed === null) return;
    const parked = this.#now() - this.#owed > PARKED_MS;
    this.#owed = null;
    if (parked && this.#playing && this.#time() - this.#shownAt > PARKED_MS / 1000) {
      film.seek(this.#at);
      this.#wanted = true;
    }
    this.#next(0);
  }

  dispose(): void {
    this.#close();
  }

  // ── The film ───────────────────────────────────────────────────────────

  async #open(source: string): Promise<void> {
    const load = new AbortController();
    this.#load = load;
    try {
      const loaded = await this.#host.load(source, load.signal);
      if (load.signal.aborted) {
        await loaded.release();
        return;
      }
      this.#loaded = loaded;
      this.#film = this.#host.open(loaded.film);
      if (this.#box.width) this.#fit(this.#film);
      this.#wanted = true;
      this.#next(0);
    } catch (error) {
      if (!load.signal.aborted) this.#fail(error);
    }
  }

  #opened(film: Film, format: FilmFormat, sound: string): void {
    this.#format = format;
    if (format.sound) this.#listen(sound);
    // Somebody moved along it before it was open.
    if (this.#at > 0) this.#move(film, this.#at);
    this.#emit({ type: "media-loaded", id: this.#id });
    this.#say();
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const request of waiting) this.#play(request);
  }

  #listen(address: string): void {
    const sound = this.#host.sound();
    this.#sound = sound;
    this.#soundOver = false;
    this.#tune();
    sound.onEnded(() => {
      if (this.#sound !== sound) return;
      this.#time();
      this.#soundOver = true;
    });
    sound.onError((error) => {
      this.#mute(sound, error);
    });
    sound.source(address);
  }

  /** The film goes on without its sound. */
  #mute(sound: AudioMedia, error: unknown): void {
    if (this.#sound !== sound) return;
    console.error("[video] the film's sound cannot be played:", error);
    this.#time();
    this.#sound = null;
    this.#retire(sound);
  }

  #retire(sound: AudioMedia): void {
    void sound.dispose().catch((error: unknown) => {
      console.error("[video] the film's sound was not let go of:", error);
    });
  }

  #tune(): void {
    const sound = this.#sound;
    if (!sound) return;
    sound.volume = this.#content.mediaMuted ? 0 : (this.#content.mediaVolume ?? 1);
    sound.playbackRate = this.#rate;
  }

  #fail(error: unknown): void {
    if (this.#failure !== null) return;
    this.#failure = message(error);
    console.error("[video]", error);
    this.#pause();
    this.#answerWaiting(this.#failure);
  }

  #answerWaiting(error: string): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const requestId of waiting) this.#answer(requestId, error);
  }

  #answer(requestId: number, error: string | null): void {
    this.#emit({ type: "media-play-result", id: this.#id, requestId, error });
  }

  #close(): void {
    const sound = this.#sound;
    this.#sound = null;
    this.#pause();
    this.#answerWaiting("Playback cancelled");
    if (this.#pictures && debugFlag("yore.media.frameDebug"))
      console.log(`[video] ${this.#source ?? ""}: ${String(this.#pictures)} pictures`);
    this.#load?.abort();
    this.#load = null;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#film?.close();
    this.#film = null;
    this.#format = null;
    this.#failure = null;
    this.#soundOver = false;
    if (sound) this.#retire(sound);
    const loaded = this.#loaded;
    this.#loaded = null;
    if (loaded)
      void loaded.release().catch((error: unknown) => {
        console.error("[video] the film was not let go of:", error);
      });
    this.#image?.delete();
    this.#image = null;
    this.#owed = null;
    this.#wanted = false;
    this.#at = 0;
    this.#shownAt = 0;
    this.#ended = false;
    this.#pictures = 0;
  }

  // ── Playing ────────────────────────────────────────────────────────────

  /** Where it is, in seconds. */
  #time(): number {
    if (!this.#playing) return this.#at;
    const now = this.#now();
    this.#at += ((now - this.#since) / 1000) * this.#rate;
    this.#since = now;
    if (this.#sound && !this.#soundOver) {
      const drift = this.#sound.currentTime - this.#at;
      this.#at += Math.abs(drift) > STEP ? drift : drift / 10;
    }
    return this.#at;
  }

  #say(): void {
    const duration = this.#format?.duration ?? 0;
    const at = Math.max(0, this.#time());
    this.#emit({
      type: "media-time",
      id: this.#id,
      currentTime: duration ? Math.min(duration, at) : at,
      duration,
    });
  }

  #play(requestId: number): void {
    if (this.#failure !== null) {
      this.#answer(requestId, this.#failure);
    } else if (this.#source === null) {
      this.#answer(requestId, "There is no film to play");
    } else if (!this.#format) {
      this.#waiting.push(requestId);
    } else if (this.#playing) {
      this.#answer(requestId, null);
    } else {
      if (this.#ended) this.#seek(0);
      void this.#start(++this.#turn).then((started) => {
        this.#answer(requestId, started ? null : "Playback cancelled");
      });
    }
  }

  /** False when something else was asked meanwhile. */
  async #start(turn: number): Promise<boolean> {
    await this.#startSound();
    if (turn !== this.#turn) return false;
    this.#playing = true;
    this.#since = this.#now();
    this.#beat = setInterval(() => {
      this.#beaten();
    }, BEAT_MS);
    this.#emit({ type: "media-playing", id: this.#id, playing: true });
    this.#next(0);
    return true;
  }

  async #startSound(): Promise<void> {
    const sound = this.#sound;
    if (!sound || this.#soundOver) return;
    try {
      await sound.play();
    } catch (error) {
      if (!isAbort(error)) this.#mute(sound, error);
    }
  }

  #pause(): void {
    this.#turn++;
    if (this.#sound) this.#sound.pause();
    if (!this.#playing) return;
    this.#time();
    this.#playing = false;
    if (this.#beat !== null) clearInterval(this.#beat);
    this.#beat = null;
    this.#say();
    this.#emit({ type: "media-playing", id: this.#id, playing: false });
  }

  #seek(seconds: number): void {
    if (!Number.isFinite(seconds)) throw new RangeError("Invalid seek time");
    const duration = this.#format?.duration ?? 0;
    const to = Math.max(0, duration ? Math.min(duration, seconds) : seconds);
    this.#at = to;
    this.#since = this.#now();
    this.#ended = false;
    const film = this.#film;
    if (film && this.#format)
      this.#guard(() => {
        this.#move(film, to);
      });
    this.#say();
  }

  #move(film: Film, to: number): void {
    if (this.#failure !== null) return;
    film.seek(to);
    this.#wanted = true;
    this.#next(0);
    const sound = this.#sound;
    if (!sound) return;
    const wasOver = this.#soundOver;
    // It may be shorter than the film: played from its end it would begin anew.
    this.#soundOver = sound.duration > 0 && to > sound.duration - SOUND_END;
    if (this.#soundOver) sound.pause();
    else {
      sound.seek(to);
      if (wasOver && this.#playing) void this.#startSound();
    }
  }

  /** Whether it was played to its end, as far as is known. */
  #atEnd(film: Film): boolean {
    if (this.#sound && !this.#soundOver) return false;
    const duration = this.#format?.duration ?? 0;
    // Nobody sees it, so nobody took its last pictures.
    if (this.#owed !== null) return duration > 0 && this.#at >= duration;
    return film.over() && this.#at >= this.#shownAt + LONG_MS / 1000;
  }

  #finish(): void {
    const duration = this.#format?.duration ?? 0;
    this.#pause();
    this.#ended = true;
    if (duration) this.#at = duration;
    this.#say();
  }

  #beaten(): void {
    this.#say();
    this.#guard(() => {
      if (this.#film && this.#playing && this.#atEnd(this.#film)) this.#finish();
    });
  }

  #guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.#fail(error);
    }
  }

  // ── Its pictures ───────────────────────────────────────────────────────

  #next(ms: number): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#guard(() => {
        this.#turnPage();
      });
    }, ms);
  }

  #turnPage(): void {
    const film = this.#film;
    const loaded = this.#loaded;
    if (!film || !loaded || this.#failure !== null) return;
    if (!this.#format) {
      const format = film.format();
      if (format) this.#opened(film, format, loaded.sound);
      this.#next(SOON_MS);
      return;
    }
    if (this.#owed !== null) return; // `presented` goes on.
    const at = this.#time();
    const picture = film.take(at);
    if (picture) {
      this.#show(picture);
      return;
    }
    if (this.#wanted) {
      if (film.over()) this.#wanted = false;
      this.#next(SOON_MS);
    } else if (this.#playing) {
      if (this.#atEnd(film)) {
        this.#finish();
        return;
      }
      const next = film.next();
      const wait = next === null ? SOON_MS : ((next - at) / this.#rate) * 1000;
      this.#next(Math.max(1, Math.min(LONG_MS, wait)));
    }
  }

  #show(picture: FilmPicture): void {
    const kit = this.#kit;
    const image = kit.MakeImage(
      {
        width: picture.width,
        height: picture.height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      picture.pixels,
      picture.stride,
    );
    if (!image) throw new Error("A picture of the film could not be drawn");
    this.#image?.delete();
    this.#image = image;
    this.#shownAt = picture.at;
    this.#wanted = false;
    this.#owed = this.#now();
    this.#pictures++;
    this.#commit();
  }

  #fit(film: Film): void {
    film.fit(this.#box.width, this.#box.height, this.#content.mediaFit === "cover");
  }

  /** Its pictures are made as large as they are shown. One that stands still is
   *  made again when it is shown larger. */
  #size(film: Film, width: number, height: number): void {
    const box = this.#box;
    if (width === box.width && height === box.height) return;
    const grew = width > box.width || height > box.height;
    this.#box = { width, height };
    this.#fit(film);
    const image = this.#image;
    if (this.#playing || !grew || !image || !this.#format) return;
    const { width: whole, height: tall } = this.#format;
    const by = Math.min(1, width / whole, height / tall);
    if (image.width() + 1 >= whole * by && image.height() + 1 >= tall * by) return;
    film.seek(this.#shownAt + 0.001);
    this.#wanted = true;
    this.#next(0);
  }
}

/** The renderer's video on this host (`SkiaVideoProvider.create`). */
export function nativeVideoSurfaces(kit: SkiaApi, host: VideoHost): SkiaVideoFactory {
  return (id, emit, commit) => new NativeVideo(kit, host, id, emit, commit);
}
