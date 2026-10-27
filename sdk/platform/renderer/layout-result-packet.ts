// A layout result's large, unchanged-style geometry crosses the worker
// boundary as transferable numeric buffers. The remaining plain state is a
// UTF-8 sidecar, decoded per node only when painting or a style read needs it.
import type { LaidOutNode } from "./scene-layout.ts";
import type { LayoutDeltaMessage } from "./skia-layout-thread.ts";
import type { Rect, WidgetId } from "./types.ts";

const RECT_FIELDS = ["left", "top", "right", "bottom", "width", "height"] as const;
const RECT_COUNT = 5;
const NUMBERS_PER_NODE = RECT_FIELDS.length * RECT_COUNT + 6;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface PackedLayoutDeltaMessage extends Omit<
  LayoutDeltaMessage,
  "type" | "changed" | "removed" | "viewports" | "removedViewports"
> {
  readonly type: "laid-out-packed";
  readonly encodeMs: number;
  readonly ids: Int32Array;
  readonly geometry: Float64Array;
  readonly offsets: Int32Array;
  readonly state: Uint8Array;
  readonly removed: Int32Array;
  readonly viewportIds: Int32Array;
  readonly viewportGeometry: Float64Array;
  readonly removedViewports: Int32Array;
}

function writeRect(out: Float64Array, offset: number, rect: Rect | undefined): void {
  for (let i = 0; i < RECT_FIELDS.length; i++) out[offset + i] = rect ? rect[RECT_FIELDS[i]!] : NaN;
}

function readRect(input: Float64Array, offset: number): Rect | undefined {
  if (Number.isNaN(input[offset]!)) return undefined;
  return {
    left: input[offset]!,
    top: input[offset + 1]!,
    right: input[offset + 2]!,
    bottom: input[offset + 3]!,
    width: input[offset + 4]!,
    height: input[offset + 5]!,
  };
}

/** The caller transfers every buffer in `transferables` with postMessage. */
export function packLayoutDelta(message: LayoutDeltaMessage): {
  packet: PackedLayoutDeltaMessage;
  transferables: Transferable[];
} {
  const started = performance.now();
  const count = message.changed.length;
  const ids = new Int32Array(count);
  const geometry = new Float64Array(count * NUMBERS_PER_NODE);
  const offsets = new Int32Array(count + 1);
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for (let i = 0; i < count; i++) {
    const node = message.changed[i]!;
    ids[i] = node.id;
    const at = i * NUMBERS_PER_NODE;
    for (const [index, rect] of [
      node.rect,
      node.contentRect,
      node.checkRect,
      node.textRect,
      node.textClipRect,
    ].entries())
      writeRect(geometry, at + index * RECT_FIELDS.length, rect);
    geometry.set(node.transform, at + RECT_FIELDS.length * RECT_COUNT);
    const {
      id: _id,
      rect: _rect,
      contentRect: _contentRect,
      checkRect: _checkRect,
      textRect: _textRect,
      textClipRect: _textClipRect,
      transform: _transform,
      ...state
    } = node;
    const part = encoder.encode(JSON.stringify(state));
    parts.push(part);
    bytes += part.byteLength;
    offsets[i + 1] = bytes;
  }
  const state = new Uint8Array(bytes);
  let position = 0;
  for (const part of parts) {
    state.set(part, position);
    position += part.byteLength;
  }
  const viewportIds = new Int32Array(message.viewports.length);
  const viewportGeometry = new Float64Array(message.viewports.length * RECT_FIELDS.length);
  for (let i = 0; i < message.viewports.length; i++) {
    const [id, rect] = message.viewports[i]!;
    viewportIds[i] = id;
    writeRect(viewportGeometry, i * RECT_FIELDS.length, rect);
  }
  const removed = Int32Array.from(message.removed);
  const removedViewports = Int32Array.from(message.removedViewports);
  const packet: PackedLayoutDeltaMessage = {
    type: "laid-out-packed",
    window: message.window,
    seq: message.seq,
    base: message.base,
    full: message.full,
    passes: message.passes,
    motionActive: message.motionActive,
    layoutMs: message.layoutMs,
    diffMs: message.diffMs,
    encodeMs: performance.now() - started,
    ids,
    geometry,
    offsets,
    state,
    removed,
    viewportIds,
    viewportGeometry,
    removedViewports,
  };
  return {
    packet,
    transferables: [
      ids.buffer,
      geometry.buffer,
      offsets.buffer,
      state.buffer,
      removed.buffer,
      viewportIds.buffer,
      viewportGeometry.buffer,
      removedViewports.buffer,
    ],
  };
}

/** Decode one node when it is first read, rather than materializing a full
 *  window in the message task. */
export function unpackLayoutNode(packet: PackedLayoutDeltaMessage, index: number): LaidOutNode {
  const at = index * NUMBERS_PER_NODE;
  const rect = readRect(packet.geometry, at)!;
  const contentRect = readRect(packet.geometry, at + RECT_FIELDS.length)!;
  const checkRect = readRect(packet.geometry, at + RECT_FIELDS.length * 2);
  const textRect = readRect(packet.geometry, at + RECT_FIELDS.length * 3);
  const textClipRect = readRect(packet.geometry, at + RECT_FIELDS.length * 4);
  const transform = Array.from(
    packet.geometry.subarray(at + RECT_FIELDS.length * RECT_COUNT, at + NUMBERS_PER_NODE),
  ) as unknown as LaidOutNode["transform"];
  const geometry = {
    id: packet.ids[index] as WidgetId,
    rect,
    contentRect,
    ...(checkRect ? { checkRect } : {}),
    ...(textRect ? { textRect } : {}),
    ...(textClipRect ? { textClipRect } : {}),
    transform,
  };
  const start = packet.offsets[index]!;
  const end = packet.offsets[index + 1]!;
  return {
    ...JSON.parse(decoder.decode(packet.state.subarray(start, end))),
    ...geometry,
  } as LaidOutNode;
}

export function unpackLayoutDelta(packet: PackedLayoutDeltaMessage): LayoutDeltaMessage {
  const changed: LaidOutNode[] = [];
  for (let i = 0; i < packet.ids.length; i++) changed.push(unpackLayoutNode(packet, i));
  const viewports: [WidgetId, Rect][] = [];
  for (let i = 0; i < packet.viewportIds.length; i++)
    viewports.push([
      packet.viewportIds[i] as WidgetId,
      readRect(packet.viewportGeometry, i * RECT_FIELDS.length)!,
    ]);
  return {
    type: "laid-out",
    window: packet.window,
    seq: packet.seq,
    base: packet.base,
    full: packet.full,
    passes: packet.passes,
    motionActive: packet.motionActive,
    layoutMs: packet.layoutMs,
    diffMs: packet.diffMs,
    changed,
    removed: [...packet.removed] as WidgetId[],
    viewports,
    removedViewports: [...packet.removedViewports] as WidgetId[],
  };
}

export function packedLayoutBytes(packet: PackedLayoutDeltaMessage): number {
  return (
    packet.ids.byteLength +
    packet.geometry.byteLength +
    packet.offsets.byteLength +
    packet.state.byteLength +
    packet.removed.byteLength +
    packet.viewportIds.byteLength +
    packet.viewportGeometry.byteLength +
    packet.removedViewports.byteLength
  );
}
