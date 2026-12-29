// A film a native host decodes: its pictures, asked for by the time. The Linux
// one is linux/apart.ts. Whoever shows it, and plays its sound, is
// video-surfaces.ts.

export interface FilmFormat {
  readonly width: number;
  readonly height: number;
  /** In seconds; 0 where nobody knows. */
  readonly duration: number;
  /** It has sound, from whose beginning its times are counted. */
  readonly sound: boolean;
}

export interface FilmPicture {
  readonly width: number;
  readonly height: number;
  /** Bytes from one line to the next. */
  readonly stride: number;
  readonly at: number;
  /** RGBA. The film's own: gone with the next picture taken. */
  readonly pixels: Uint8Array;
}

/** No call of it waits: it is decoded elsewhere. */
export interface Film {
  /** Null until it is open. Throws once it cannot be played. */
  format(): FilmFormat | null;
  /** The picture due at `clock`, if it is another than the last one taken. */
  take(clock: number): FilmPicture | null;
  /** When the one after it is due, if that is known. */
  next(): number | null;
  /** Its last picture was taken. */
  over(): boolean;
  /** Goes to `seconds`, whose picture is due at once. Neither this nor `fit`
   *  says that it cannot be played any more. */
  seek(seconds: number): void;
  /** How large it is shown, in pixels of the screen; `cover` where it fills
   *  that and is cut off. Its pictures are made no larger. */
  fit(width: number, height: number, cover: boolean): void;
  close(): void;
}

/** One that can be waited for. */
export interface AwaitedFilm extends Film {
  /** Waits until what was asked last has a picture. False: there is none in it,
   *  or not within `ms`. Throws when it cannot be decoded. */
  made(ms: number): Promise<boolean>;
}

/** A film an address was made ready for. */
export interface LoadedFilm {
  readonly film: FilmSource;
  /** The address its sound is played from. */
  readonly sound: string;
  /** Once nobody plays it. */
  release(): Promise<void>;
}

/** What a film is opened from: a file's path, or its bytes. */
export type FilmSource = string | Uint8Array;
