import { required } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";

import type { SkiaDesktopFrameReceipt } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import {
  NativeDesktopFramePublisher,
  type NativeDesktopFrameIdentity,
} from "./native-desktop-frame-publisher.ts";

function receipt(live: { value: boolean }): SkiaDesktopFrameReceipt {
  return Object.freeze({
    frame: Object.freeze({
      surface: {} as SkiaDesktopFrameReceipt["frame"]["surface"],
      surfacePixels: Object.freeze({ width: 2, height: 2 }),
      geometry: Object.freeze({ width: 2, height: 2, scale: 1 }),
    }),
    current: () => live.value,
  });
}

function identity(
  generation: bigint,
  revision: bigint,
  live = { value: true },
): NativeDesktopFrameIdentity {
  return Object.freeze({ generation, geometryRevision: revision, receipt: receipt(live) });
}

const layout = Object.freeze({ width: 2, height: 2, rowBytes: 8 });
const pixels = (value: number) => new Uint8Array(16).fill(value);

describe("native desktop frame publisher", () => {
  test("saturates at one immutable snapshot and coalesces one redraw", () => {
    const publisher = new NativeDesktopFramePublisher(16);
    const frame = identity(1n, 10n);
    publisher.bind(frame);
    const firstSource = pixels(1);
    const captured = publisher.captureDraw(frame, layout, () => firstSource);
    expect(captured.status).toBe("captured");
    firstSource.fill(9);
    expect([
      ...required(publisher.pending, "scripts/native/native-desktop-frame-publisher.test.ts:40")
        .pixels,
    ]).toEqual([...pixels(1)]);

    let secondSnapshotCalls = 0;
    expect(
      publisher.captureDraw(frame, layout, () => {
        secondSnapshotCalls++;
        return pixels(2);
      }),
    ).toEqual({ status: "redraw-latched" });
    expect(secondSnapshotCalls).toBe(0);
    const pending = required(
      publisher.pending,
      "scripts/native/native-desktop-frame-publisher.test.ts:50",
    );
    expect(publisher.confirmAccepted(pending)).toBe(true);
    expect(publisher.takeRedraw(frame)).toBe(true);
    expect(publisher.takeRedraw(frame)).toBe(false);
    publisher.dispose();
  });

  test("retains invalidation requested reentrantly during snapshot capture", () => {
    const publisher = new NativeDesktopFramePublisher(16);
    const frame = identity(2n, 20n);
    publisher.bind(frame);
    const captured = publisher.captureDraw(frame, layout, () => {
      expect(publisher.requestRedraw(frame)).toBe(true);
      return pixels(3);
    });
    expect(captured.status).toBe("captured");
    expect(
      publisher.confirmAccepted(
        required(publisher.pending, "scripts/native/native-desktop-frame-publisher.test.ts:66"),
      ),
    ).toBe(true);
    expect(publisher.takeRedraw(frame)).toBe(true);
    publisher.dispose();
  });

  test("disposal from a snapshot callback makes that capture stale without publishing", () => {
    const publisher = new NativeDesktopFramePublisher(16);
    const frame = identity(20n, 200n);
    publisher.bind(frame);
    expect(
      publisher.captureDraw(frame, layout, () => {
        publisher.dispose();
        return pixels(3);
      }),
    ).toEqual({ status: "stale" });
    expect(publisher.pending).toBeNull();
    expect(() => publisher.requestRedraw(frame)).toThrow("disposed");
  });

  test("a stale outer callback cannot clear or overwrite a reentrant replacement capture", () => {
    const publisher = new NativeDesktopFramePublisher(16);
    const oldFrame = identity(21n, 210n);
    const nextFrame = identity(22n, 211n);
    publisher.bind(oldFrame);
    expect(
      publisher.captureDraw(oldFrame, layout, () => {
        publisher.bind(nextFrame);
        expect(publisher.captureDraw(nextFrame, layout, () => pixels(6)).status).toBe("captured");
        return pixels(5);
      }),
    ).toEqual({ status: "stale" });
    expect(publisher.pending).toMatchObject({
      generation: 22n,
      geometryRevision: 211n,
      sequence: 1n,
    });
    expect([
      ...required(publisher.pending, "scripts/native/native-desktop-frame-publisher.test.ts:102")
        .pixels,
    ]).toEqual([...pixels(6)]);
    publisher.dispose();
  });

  test("resize cancels the old pending identity and refuses stale postDraw", () => {
    const publisher = new NativeDesktopFramePublisher(16);
    const oldLive = { value: true };
    const oldFrame = identity(3n, 30n, oldLive);
    const nextFrame = identity(4n, 31n);
    publisher.bind(oldFrame);
    publisher.captureDraw(oldFrame, layout, () => pixels(4));
    publisher.requestRedraw(oldFrame);
    oldLive.value = false;
    const discarded = publisher.bind(nextFrame);
    expect(discarded?.generation).toBe(3n);
    expect(discarded?.geometryRevision).toBe(30n);
    expect(publisher.pending).toBeNull();
    expect(publisher.captureDraw(oldFrame, layout, () => pixels(5))).toEqual({ status: "stale" });
    const next = publisher.captureDraw(nextFrame, layout, () => pixels(6));
    expect(next.status).toBe("captured");
    expect(publisher.pending).toMatchObject({ generation: 4n, geometryRevision: 31n });
    publisher.dispose();
  });

  test("cancellation and stale receipts release exactly one accepted identity", () => {
    const publisher = new NativeDesktopFramePublisher(16);
    const live = { value: true };
    const frame = identity(5n, 40n, live);
    publisher.bind(frame);
    publisher.captureDraw(frame, layout, () => pixels(7));
    const discarded = publisher.cancelGeneration(5n);
    expect(discarded).not.toBeNull();
    expect(publisher.cancelGeneration(5n)).toBeNull();
    expect(publisher.requestRedraw(frame)).toBe(false);
    expect(publisher.captureDraw(frame, layout, () => pixels(8))).toEqual({ status: "stale" });
    live.value = false;
    expect(() => publisher.bind(frame)).toThrow("stale");
    publisher.dispose();
  });

  test("checks layout, private storage, and snapshot capacity before publication", () => {
    const publisher = new NativeDesktopFramePublisher(15);
    const frame = identity(6n, 50n);
    publisher.bind(frame);
    expect(() => publisher.captureDraw(frame, layout, () => pixels(1))).toThrow("cap exceeded");
    expect(publisher.pending).toBeNull();
    expect(() => publisher.captureDraw(frame, { ...layout, rowBytes: 7 }, () => pixels(1))).toThrow(
      "layout",
    );
    expect(publisher.pending).toBeNull();
    publisher.dispose();
  });
});
