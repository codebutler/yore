import { expect, test } from "bun:test";
import { Box } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { RetainedScene } from "../../sdk/platform/renderer/retained-scene.ts";
import { SceneLayout } from "../../sdk/platform/renderer/scene-layout.ts";
import { buildNetworkLogList } from "./network-log-view.ts";
import type { NetLogEvent } from "./store.ts";

const events: NetLogEvent[] = [
  {
    id: 1,
    ts: 1_725_000_000_123,
    direction: "tx",
    action: "announce",
    target: "peer-alpha-long",
    size: 1536,
    roomId: "room-north",
  },
  {
    id: 2,
    ts: 1_725_000_001_987,
    direction: "rx",
    action: "sync-long-action",
    peerId: "peer-beta-long",
    size: 42,
    roomId: "room-south-with-a-long-name",
  },
];

test("production network log rows share all six columns in headless layout", () => {
  const list = buildNetworkLogList(signal(events), signal<number | null>(null));
  const root = new Box().w(720).h(120).child(list);
  const snapshot = root.snapshot();
  const rows = snapshot.children[0].children;
  const scene = new RetainedScene(snapshot);
  const layout = new SceneLayout();
  try {
    layout.flush(scene, {
      metrics: {
        viewportWidth: 720,
        viewportHeight: 120,
        containingWidth: 720,
        containingHeight: 120,
        fontSize: 13,
        characterWidth: 6.5,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 13, lineHeight: 1.3 },
      // Deterministic synthetic metrics exercise layout structure; they are
      // not a real-font DOM parity oracle.
      measureText: (text, style, width) => ({
        width: Math.min(width ?? Infinity, text.length * Number(style.size) * 0.52),
        height: Number(style.size) * Number(style.lineHeight ?? 1),
      }),
    });

    expect(rows).toHaveLength(2);
    const rowRects = rows.map((row) => layout.get(row.id).rect);
    const cells = rows.map((row) => row.children.map((cell) => layout.get(cell.id).rect));
    expect(rowRects.map(({ left, width }) => ({ left, width }))).toEqual([
      { left: 0, width: 720 },
      { left: 0, width: 720 },
    ]);
    for (const row of rowRects) expect(row.height).toBeCloseTo(21.9, 5);
    // The rows share their columns. Yoga sizes each row's tracks in float32,
    // so one calculation may leave them a couple of ulps apart (87.36000061
    // and 87.36001587, measured once no restyle forced a second one).
    const aligned = (a: readonly number[], b: readonly number[]) => {
      expect(a).toHaveLength(b.length);
      a.forEach((value, index) => {
        expect(value).toBeCloseTo(b[index], 4);
      });
    };
    aligned(
      cells[0].map((cell) => cell.left),
      cells[1].map((cell) => cell.left),
    );
    aligned(
      cells[0].map((cell) => cell.width),
      cells[1].map((cell) => cell.width),
    );
    expect(cells[0][0].width).toBe(56);
    expect(cells[0][1].width).toBe(16);
    expect(cells[0][4].width).toBe(64);
    expect(cells[0][5].left + cells[0][5].width).toBe(712);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});
