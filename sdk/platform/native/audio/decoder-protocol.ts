/** Closed messages exchanged only by the native audio decoder owner and its worker. */
export interface AudioFormat {
  sampleRate: number;
  channels: number;
  duration: number;
}
/** One file's sound, decoded piece by piece; every call is synchronous. */
export interface NativeAudioDecoder extends AudioFormat {
  read(frames: number): Float32Array<ArrayBuffer>[];
  seek(seconds: number): void;
  close(): void;
}
export type AudioDecoderRequest =
  | { id: number; operation: "open"; bytes: ArrayBuffer }
  /** The file at a path, read as it is decoded (blob-files.ts). */
  | { id: number; operation: "open"; file: string }
  | { id: number; operation: "read"; frames: number }
  | { id: number; operation: "seek"; seconds: number }
  | { id: number; operation: "close" };
export interface AudioDecoderReply {
  id: number;
  result?: AudioFormat | Float32Array<ArrayBuffer>[];
  error?: Error;
}
