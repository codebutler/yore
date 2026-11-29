// Private drawing-worker ownership contract. Concrete hosts choose their wire
// attachment type; shared VM control flow only reads its closed operation/id.
import type { DrawingPicture, SurfaceRequest } from "./thread.ts";
import type { PixelsSpec } from "./surfaces.ts";

export type SurfaceMessage = Pick<SurfaceRequest, "type" | "op" | "surface">;

export interface SurfaceHostEvents {
  /** A trace line (the page's yore.wrench.frameDebug). */
  trace(text: string): void;
  /** A picture (op "picture") reached its surface. */
  pictureDrawn(surface: number): void;
  picture(surface: number, value: DrawingPicture): void;
  /** The answer to a `read`: the surface's pixels, or null when not held. */
  pixels(surface: number, request: number, pixels: PixelsSpec | null): void;
  /** A surface request failed. */
  failed(message: string): void;
}

export interface SurfaceHost<Message extends SurfaceMessage> {
  handle(request: Message): void;
  /** Settles once every request handled so far has run. */
  ready(): Promise<unknown>;
  /** End the frames drawn since the last flush: the surfaces that showed one. */
  flush(): Promise<number[]>;
}
