/** Owned buffers transferred from the synthesis worker to its caller. */
export interface SpeechSamples {
  readonly pcm: Float32Array<ArrayBuffer>;
  readonly sampleRate: number;
  readonly lowpass?: number;
  readonly energy: Float32Array<ArrayBuffer>;
}
export interface SynthesisRequest {
  readonly id: number;
  readonly engine: string;
  readonly text: string;
}
export type SynthesisReply =
  | { readonly id: number; readonly result: SpeechSamples | null }
  | { readonly id: number; readonly error: Error };
