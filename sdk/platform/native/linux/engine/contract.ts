// What an engine in a process of its own is to the app that shows it
// (process.ts starts one).

/** A picture the engine has drawn. Its pixels stay as they are until it is
 *  `taken`. */
export interface EnginePicture {
  readonly which: number;
  readonly width: number;
  readonly height: number;
  /** RGBA, with nothing between the rows. */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
  /** How wide it is for its height, also where its pixels are not square. */
  readonly aspect: number;
}

/** A controller, in the order of the web's standard gamepad. */
export interface EnginePad {
  readonly index: number;
  /** The buttons held, as bits. */
  readonly buttons: number;
  /** Six, from -1 to 1. */
  readonly axes: readonly number[];
}

export interface EngineKey {
  readonly down: boolean;
  readonly again: boolean;
  /** The key's USB usage number, page 7. */
  readonly usage: number;
  /** What it types, 0 for nothing. */
  readonly character: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export interface EnginePointer {
  readonly what: "move" | "down" | "up";
  readonly button: number;
  /** In the picture, from 0 to 1. */
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
}

export interface EngineLaunch {
  /** The engine's program. */
  readonly program: string;
  readonly words: readonly string[];
  /** What the user knows it as, for when it crashes. */
  readonly label: string;
  /** The most pixels one of its pictures has; 0: it draws none. */
  readonly pixels: number;
  /** It runs. */
  ready?(): void;
  picture?(picture: EnginePicture): void;
  /** Sound to play, the channels beside one another. */
  sound?(rate: number, channels: number, samples: Int16Array<ArrayBuffer>): void;
  /** One of the engine's own messages. */
  own?(kind: number, bytes: Uint8Array<ArrayBuffer>): void;
  /** It has ended. `trouble`: why, unless it was told to. */
  ended?(trouble: string | null): void;
}

export interface EngineProcess {
  /** Says one of the engine's own messages, `parts` one after another. */
  say(kind: number, ...parts: readonly Uint8Array[]): void;
  taken(picture: EnginePicture): void;
  pause(): void;
  resume(): void;
  /** The size it is shown at, in the screen's pixels. */
  size(width: number, height: number): void;
  key(key: EngineKey): void;
  pointer(pointer: EnginePointer): void;
  wheel(dx: number, dy: number): void;
  pads(pads: readonly EnginePad[]): void;
  /** Ends it; resolves once it has. What it says until then is still heard. */
  end(): Promise<void>;
}

export type StartEngine = (launch: EngineLaunch) => EngineProcess;
