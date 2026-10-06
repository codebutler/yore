// What Pinball's driver sends its playfield worker (playfield-worker.ts):
// the table once (walls, slingshots, bumpers), then each frame's moving
// parts. Plain JSON, so it crosses to the worker as a message. Pure.

import type { JsonValue } from "../../sdk/std/json-value.ts";

/** A segment, x0 y0 x1 y1. */
export type Segment = [number, number, number, number];

/** The table's fixed parts, sent once. */
export type PlayfieldTable = {
  readonly kind: "table";
  readonly width: number;
  readonly height: number;
  /** The plunger lane's left edge and width. */
  readonly lane: [number, number];
  readonly walls: Segment[];
  readonly slings: Segment[];
  /** Bumpers, x y radius. */
  readonly bumpers: [number, number, number][];
};

/** One frame's moving parts. */
export type PlayfieldFrame = {
  readonly kind: "frame";
  /** Each flipper, pivot to tip. */
  readonly flippers: Segment[];
  readonly flipperWidth: number;
  /** The ball, x y radius. */
  readonly ball: [number, number, number];
  /** Bumper flashes, x y radius strength (1 fresh → 0 gone). */
  readonly flashes: [number, number, number, number][];
  /** The plunger's charge, 0 to 1, while the ball waits in the lane. */
  readonly charge: number | null;
};

export type PlayfieldMessage = PlayfieldTable | PlayfieldFrame;

/** Whether a message is one of these. */
export function isPlayfieldMessage(data: JsonValue): data is PlayfieldMessage {
  if (typeof data !== "object" || data === null || !("kind" in data)) return false;
  const kind = (data as { readonly [key: string]: JsonValue })["kind"];
  return kind === "table" || kind === "frame";
}
