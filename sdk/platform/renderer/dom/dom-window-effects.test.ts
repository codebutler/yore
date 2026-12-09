import { describe, expect, test } from "bun:test";
import { flip, genieMinimize } from "./dom-window-effects.ts";
import type { WindowHandle } from "./window.ts";

interface FakeWindowState {
  readonly element: { style: { visibility: string } };
  readonly animatingHistory: boolean[];
  readonly handle: WindowHandle;
}

function makeFakeWindow(options?: {
  runFrameAnimation?: WindowHandle["runFrameAnimation"];
}): FakeWindowState {
  const element = { style: { visibility: "" } };
  const animatingHistory: boolean[] = [];
  const handle = {
    _platformElement: () => element as unknown as HTMLElement,
    setFlags: (flags: { animating?: boolean }) => {
      if (typeof flags.animating === "boolean") animatingHistory.push(flags.animating);
    },
    runFrameAnimation: options?.runFrameAnimation ?? (() => Promise.resolve()),
  } as unknown as WindowHandle;
  return { element, animatingHistory, handle };
}

const TARGET = { left: 10, top: 700, width: 80, height: 24 };
const SNAPSHOT_RECT = { left: 100, top: 80, width: 320, height: 200 };
const FAKE_SNAPSHOT = {
  canvas: {} as HTMLCanvasElement,
  rect: SNAPSHOT_RECT,
  dpr: 1,
};

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("dom-window-effects genieMinimize error cleanup", () => {
  test("restores visibility and compositor skip when runGenie returns false after onPrimed", async () => {
    const lead = makeFakeWindow();
    const companion = makeFakeWindow();
    const members = [lead.handle, companion.handle];
    const skipCalls: Array<{ handle: WindowHandle; skipped: boolean }> = [];
    const wobbleCancels: HTMLElement[] = [];
    let completed = 0;
    let visibilityDuringGenie: string[] = [];

    const ok = await genieMinimize(
      lead.handle,
      TARGET,
      members,
      () => {
        completed++;
      },
      {
        captureSnapshot: () => Promise.resolve(FAKE_SNAPSHOT),
        cancelWobble: (el) => {
          wobbleCancels.push(el);
        },
        skip: (handle, skipped) => {
          skipCalls.push({ handle, skipped });
        },
        runGenie: (_target, _direction, opts) => {
          opts?.onPrimed?.();
          visibilityDuringGenie = [
            lead.element.style.visibility,
            companion.element.style.visibility,
          ];
          return Promise.resolve(false);
        },
      },
    );

    expect(ok).toBe(false);
    expect(completed).toBe(0);
    expect(visibilityDuringGenie).toEqual(["hidden", "hidden"]);
    expect(wobbleCancels).toEqual([
      lead.element as unknown as HTMLElement,
      companion.element as unknown as HTMLElement,
    ]);
    expect(lead.element.style.visibility).toBe("");
    expect(companion.element.style.visibility).toBe("");
    expect(skipCalls).toEqual([
      { handle: lead.handle, skipped: true },
      { handle: companion.handle, skipped: true },
      { handle: lead.handle, skipped: false },
      { handle: companion.handle, skipped: false },
    ]);
  });

  test("restores visibility and compositor skip when runGenie rejects after onPrimed", async () => {
    const lead = makeFakeWindow();
    const companion = makeFakeWindow();
    const members = [lead.handle, companion.handle];
    const skipCalls: Array<{ handle: WindowHandle; skipped: boolean }> = [];
    let completed = 0;

    const ok = await genieMinimize(
      lead.handle,
      TARGET,
      members,
      () => {
        completed++;
      },
      {
        captureSnapshot: () => Promise.resolve(FAKE_SNAPSHOT),
        cancelWobble: () => {},
        skip: (handle, skipped) => {
          skipCalls.push({ handle, skipped });
        },
        runGenie: (_target, _direction, opts) => {
          opts?.onPrimed?.();
          return Promise.reject(new Error("webgl context lost"));
        },
      },
    );

    expect(ok).toBe(false);
    expect(completed).toBe(0);
    expect(lead.element.style.visibility).toBe("");
    expect(companion.element.style.visibility).toBe("");
    expect(skipCalls).toEqual([
      { handle: lead.handle, skipped: true },
      { handle: companion.handle, skipped: true },
      { handle: lead.handle, skipped: false },
      { handle: companion.handle, skipped: false },
    ]);
  });

  test("does not touch visibility or skip when runGenie bails before onPrimed", async () => {
    const lead = makeFakeWindow();
    lead.element.style.visibility = "visible";
    const skipCalls: Array<{ handle: WindowHandle; skipped: boolean }> = [];
    let completed = 0;

    const ok = await genieMinimize(
      lead.handle,
      TARGET,
      [lead.handle],
      () => {
        completed++;
      },
      {
        captureSnapshot: () => Promise.resolve(FAKE_SNAPSHOT),
        cancelWobble: () => {},
        skip: (handle, skipped) => {
          skipCalls.push({ handle, skipped });
        },
        runGenie: () => Promise.resolve(false),
      },
    );

    expect(ok).toBe(false);
    expect(completed).toBe(0);
    expect(lead.element.style.visibility).toBe("visible");
    expect(skipCalls).toEqual([]);
  });

  test("restores members hidden before onComplete on successful warp", async () => {
    const lead = makeFakeWindow();
    const events: string[] = [];

    const ok = await genieMinimize(
      lead.handle,
      TARGET,
      [lead.handle],
      () => {
        events.push(`complete:${lead.element.style.visibility}`);
      },
      {
        captureSnapshot: () => Promise.resolve(FAKE_SNAPSHOT),
        cancelWobble: () => {
          events.push("cancelWobble");
        },
        skip: (_handle, skipped) => {
          events.push(`skip:${String(skipped)}`);
        },
        runGenie: (_target, _direction, opts) => {
          opts?.onPrimed?.();
          events.push(`primed:${lead.element.style.visibility}`);
          return Promise.resolve(true);
        },
      },
    );

    expect(ok).toBe(true);
    expect(lead.element.style.visibility).toBe("");
    expect(events).toEqual([
      "cancelWobble",
      "skip:true",
      "primed:hidden",
      "skip:false",
      "complete:",
    ]);
  });

  test("returns false cleanly when snapshot capture rejects", async () => {
    const lead = makeFakeWindow();
    let completed = 0;

    const ok = await genieMinimize(
      lead.handle,
      TARGET,
      [lead.handle],
      () => {
        completed++;
      },
      {
        captureSnapshot: () => Promise.reject(new Error("capture failed")),
        cancelWobble: () => {},
        skip: () => {},
        runGenie: () => Promise.resolve(true),
      },
    );

    expect(ok).toBe(false);
    expect(completed).toBe(0);
  });

  test("restores already-hidden members when onPrimed throws partway through", async () => {
    const lead = makeFakeWindow();
    const companion = makeFakeWindow();
    const skipCalls: Array<{ handle: WindowHandle; skipped: boolean }> = [];
    let completed = 0;

    const ok = await genieMinimize(
      lead.handle,
      TARGET,
      [lead.handle, companion.handle],
      () => {
        completed++;
      },
      {
        captureSnapshot: () => Promise.resolve(FAKE_SNAPSHOT),
        cancelWobble: () => {},
        skip: (handle, skipped) => {
          skipCalls.push({ handle, skipped });
          if (skipped && handle === companion.handle) {
            throw new Error("compositor skip failed");
          }
        },
        runGenie: (_target, _direction, opts) => {
          opts?.onPrimed?.();
          return Promise.resolve(true);
        },
      },
    );

    expect(ok).toBe(false);
    expect(completed).toBe(0);
    expect(lead.element.style.visibility).toBe("");
    expect(companion.element.style.visibility).toBe("");
    expect(skipCalls).toEqual([
      { handle: lead.handle, skipped: true },
      { handle: companion.handle, skipped: true },
      { handle: lead.handle, skipped: false },
      { handle: companion.handle, skipped: false },
    ]);
  });
});

describe("dom-window-effects flip error cleanup", () => {
  test("clears animating and calls onComplete without unhandled rejection when scaleOverlay rejects", async () => {
    const first = makeFakeWindow();
    const second = makeFakeWindow();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let completed = 0;
      flip(
        [first.handle, second.handle],
        TARGET,
        "minimize",
        () => {
          completed++;
        },
        {
          hostsEnabled: () => true,
          animationDuration: () => 100,
          scaleOverlay: () => Promise.reject(new Error("overlay failed")),
        },
      );

      expect(first.animatingHistory).toEqual([true]);
      expect(second.animatingHistory).toEqual([true]);

      await flushAsync();

      expect(first.animatingHistory).toEqual([true, false]);
      expect(second.animatingHistory).toEqual([true, false]);
      expect(completed).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("clears animating and calls onComplete without unhandled rejection when runFrameAnimation rejects", async () => {
    const first = makeFakeWindow({
      runFrameAnimation: () => Promise.resolve(),
    });
    const second = makeFakeWindow({
      runFrameAnimation: () => Promise.reject(new Error("frame animation rejected")),
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let completed = 0;
      flip(
        [first.handle, second.handle],
        TARGET,
        "restore",
        () => {
          completed++;
        },
        {
          hostsEnabled: () => false,
          animationDuration: () => 100,
        },
      );

      expect(first.animatingHistory).toEqual([true]);
      expect(second.animatingHistory).toEqual([true]);

      await flushAsync();

      expect(first.animatingHistory).toEqual([true, false]);
      expect(second.animatingHistory).toEqual([true, false]);
      expect(completed).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("clears animating and calls onComplete when runFrameAnimation throws synchronously", async () => {
    const first = makeFakeWindow({
      runFrameAnimation: () => Promise.reject(new Error("earlier pending rejection")),
    });
    const second = makeFakeWindow({
      runFrameAnimation: () => {
        throw new Error("sync setup failure");
      },
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let completed = 0;
      flip(
        [first.handle, second.handle],
        TARGET,
        "minimize",
        () => {
          completed++;
        },
        {
          hostsEnabled: () => false,
          animationDuration: () => 100,
        },
      );

      await flushAsync();

      expect(first.animatingHistory).toEqual([true, false]);
      expect(second.animatingHistory).toEqual([true, false]);
      expect(completed).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("clears animating and calls onComplete on normal completion", async () => {
    const win = makeFakeWindow({
      runFrameAnimation: () => Promise.resolve(),
    });
    let completed = 0;
    flip(
      [win.handle],
      TARGET,
      "minimize",
      () => {
        completed++;
      },
      {
        hostsEnabled: () => false,
        animationDuration: () => 100,
      },
    );

    expect(win.animatingHistory).toEqual([true]);
    await flushAsync();
    expect(win.animatingHistory).toEqual([true, false]);
    expect(completed).toBe(1);
  });
});
