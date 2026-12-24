import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTree, type SkiaPointerSample } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import type { UiEnvironment } from "../ui-environment.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
function fixture(blocked = false, scale = 1, ui?: UiEnvironment, prepare?: (target: Box) => void) {
  const surface = requireFixture(
    kit.MakeSurface(300 * scale, 100 * scale),
    "skia-file-drag.test.ts:17: expected kit.MakeSurface(300 * scale, 100 * scale)",
  );
  const text = new SkiaText(kit, {});
  const trees: SkiaTree[] = [];
  const renderer = new SkiaWidgetRenderer("direct", () => [...trees].reverse());
  const source = new Box().w(100).h(100);
  const target = new Box().w(100).h(100);
  const events: string[] = [];
  source.fileDragSource({
    paths: () => [],
    itemId: "furniture",
    onStart: () => {
      events.push("start");
    },
    onEnd: () => {
      events.push("end");
    },
  });
  target.fileDropTarget({
    accepts: (paths, itemId) => paths.length > 0 || itemId === "furniture",
    dropEffect: "move",
    onOver: (paths, point, itemId) => {
      events.push(
        `over:${String(itemId)}:${paths.join(",")}:${String(point.x)},${String(point.y)}`,
      );
    },
    onLeave: () => {
      events.push("leave");
    },
    onDrop: (paths, point, itemId) => {
      events.push(
        `drop:${String(itemId)}:${paths.join(",")}:${String(point.x)},${String(point.y)}`,
      );
    },
  });
  prepare?.(target);
  const roots = blocked ? [source, target, new Box().w(100).h(100)] : [source, target];
  const mounts = roots.map((root, index) => {
    const mount = root.mount(
      renderer,
      {
        kit,
        surface,
        text,
        scale,
        left: Math.min(index, 1) * 100,
        palette: themePalette("light"),
        environment: {
          typography: { family: "ui", size: 14 },
          metrics: {
            viewportWidth: 300,
            viewportHeight: 100,
            containingWidth: 100,
            containingHeight: 100,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
          },
        },
      },
      ui,
    );
    trees.push(renderer.tree(root.id));
    return mount;
  });
  const pointer = (
    type: SkiaPointerSample["type"],
    x: number,
    y = 20,
    extra: Partial<SkiaPointerSample> = {},
  ) =>
    renderer.pointer(trees[0], {
      type,
      x,
      y,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: type === "up" || type === "cancel" ? 0 : 1,
      ...extra,
    });
  return {
    source,
    target,
    trees,
    renderer,
    mounts,
    events,
    pointer,
    dispose() {
      for (const mount of mounts) mount.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("retained file drag preserves pathless identity, client point and ordering across roots", () => {
  const app = fixture();
  try {
    app.pointer("down", 20);
    app.pointer("move", 22);
    expect(app.events).toEqual([]);
    app.pointer("move", 140);
    app.pointer("up", 160, 35);
    expect(app.events).toEqual([
      "start",
      "over:furniture::140,20",
      "over:furniture::160,35",
      "drop:furniture::160,35",
      "end",
    ]);
    expect(app.trees[0].pointerLifetimes.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("release outside every target sends leave/end and no drop", () => {
  const app = fixture();
  try {
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.pointer("move", 240);
    app.pointer("up", 240);
    expect(app.events).toEqual(["start", "over:furniture::140,20", "leave", "end"]);
  } finally {
    app.dispose();
  }
});

test("file paths are copied at drag start and rechecked at release", () => {
  const app = fixture();
  const paths = ["/Home/a", "/Home/b"];
  try {
    app.source.fileDragSource({
      paths: () => paths,
      onEnd: () => {
        app.events.push("end");
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    paths[0] = "/Home/replaced";
    app.pointer("up", 150);
    expect(app.events).toEqual([
      "over:undefined:/Home/a,/Home/b:140,20",
      "over:undefined:/Home/a,/Home/b:150,20",
      "drop:undefined:/Home/a,/Home/b:150,20",
      "end",
    ]);
  } finally {
    app.dispose();
  }
});

for (const ending of ["pointer", "session", "cancel", "capture-loss"] as const)
  test(`active file drag cancels on ${ending} without dropping`, () => {
    const app = fixture();
    try {
      app.pointer("down", 20);
      app.pointer("move", 140);
      if (ending === "pointer")
        app.renderer.cancelHostInput(app.trees[0], { type: "pointer", pointerId: 1 });
      else if (ending === "session") app.renderer.cancelHostInputSession(app.trees);
      else
        app.pointer("cancel", 140, 20, ending === "capture-loss" ? { streamCapture: "lost" } : {});
      expect(app.events).toEqual(["start", "over:furniture::140,20", "leave", "end"]);
      app.pointer("up", 140);
      expect(app.events).toHaveLength(4);
    } finally {
      app.dispose();
    }
  });

for (const mode of ["right", "middle", "touch", "secondary", "chord"] as const)
  test(`${mode} input does not start retained file drag`, () => {
    const app = fixture();
    try {
      const extra: Partial<SkiaPointerSample> =
        mode === "right"
          ? { button: 2, buttons: 2 }
          : mode === "middle"
            ? { button: 1, buttons: 4 }
            : mode === "touch"
              ? { pointerType: "touch" }
              : mode === "secondary"
                ? { primary: false }
                : { buttons: 3 };
      app.pointer("down", 20, 20, extra);
      app.pointer("move", 140, 20, extra);
      app.pointer("up", 140, 20, { ...extra, buttons: 0 });
      expect(app.events).toEqual([]);
    } finally {
      app.dispose();
    }
  });

test("target rejection at release never drops stale accepted payload", () => {
  const app = fixture();
  let accepted = true;
  try {
    app.target.fileDropTarget({
      accepts: () => accepted,
      onOver: () => {
        app.events.push("over");
      },
      onLeave: () => {
        app.events.push("leave");
      },
      onDrop: () => {
        app.events.push("drop");
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    accepted = false;
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "over", "leave", "end"]);
  } finally {
    app.dispose();
  }
});

test("onOver replacement cannot drop or leave the replacement target for an old visit", () => {
  const app = fixture();
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onOver: () => {
        app.target.fileDropTarget({
          accepts: () => true,
          onDrop: () => {
            app.events.push("replacement-drop");
          },
          onLeave: () => {
            app.events.push("replacement-leave");
          },
        });
      },
      onDrop: () => {
        app.events.push("old-drop");
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 25);
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "end"]);
  } finally {
    app.dispose();
  }
});

test("source replacement during start cannot complete on the new source callback", () => {
  const app = fixture();
  try {
    app.source.fileDragSource({
      paths: () => [],
      itemId: "furniture",
      onStart: () => {
        app.events.push("old-start");
        app.source.fileDragSource({
          paths: () => [],
          itemId: "replacement",
          onEnd: () => {
            app.events.push("replacement-end");
          },
        });
      },
      onEnd: () => {
        app.events.push("old-end");
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.pointer("up", 140);
    expect(app.events).toEqual(["old-start"]);
  } finally {
    app.dispose();
  }
});

test("removed target root never receives a stale drop", () => {
  const app = fixture();
  try {
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.mounts[1].dispose();
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "over:furniture::140,20", "end"]);
  } finally {
    app.dispose();
  }
});

test("reentrant movement from onOver supersedes the original drop observation", () => {
  const app = fixture();
  let reenter = false;
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onOver: () => {
        app.events.push("over");
        if (reenter) app.pointer("move", 240);
      },
      onLeave: () => {
        app.events.push("leave");
      },
      onDrop: () => {
        app.events.push("drop");
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    reenter = true;
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "over", "over", "leave", "end"]);
  } finally {
    app.dispose();
  }
});

test("throwing drop still ends exactly once and preserves the original error", () => {
  const app = fixture();
  const failure = new Error("drop failed");
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onDrop: () => {
        throw failure;
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    expect(() => app.pointer("up", 140)).toThrow(failure);
    expect(app.events).toEqual(["start", "end"]);
    expect(app.trees[0].pointerLifetimes.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("a recognized drag suppresses ordinary click activation", () => {
  const app = fixture();
  let presses = 0;
  try {
    widgetKernel(app.source)
      .onPressEvent(() => {
        presses++;
      })
      .flush();
    app.pointer("down", 20);
    app.pointer("move", 30);
    app.pointer("up", 20);
    expect(presses).toBe(0);
    app.pointer("down", 20);
    app.pointer("up", 20);
    expect(presses).toBe(1);
  } finally {
    app.dispose();
  }
});

for (const completion of ["drop", "end", "session"] as const)
  test(`${completion} callback replacement pointer survives old drag completion`, () => {
    const app = fixture();
    let presses = 0;
    let replacement = false;
    try {
      widgetKernel(app.source)
        .onPressEvent(() => {
          presses++;
        })
        .flush();
      const acquire = () => {
        replacement = true;
        app.pointer("down", 20);
      };
      if (completion === "drop")
        app.target.fileDropTarget({ accepts: () => true, onDrop: acquire });
      else app.source.fileDragSource({ paths: () => [], itemId: "furniture", onEnd: acquire });
      app.pointer("down", 20);
      app.pointer("move", 140);
      if (completion === "session") app.renderer.cancelHostInputSession(app.trees);
      else app.pointer("up", 140);
      expect(replacement).toBe(true);
      expect(app.trees[0].pointerLifetimes.size).toBe(1);
      app.pointer("up", 20);
      expect(presses).toBe(1);
      expect(app.trees[0].pointerLifetimes.size).toBe(0);
    } finally {
      app.dispose();
    }
  });

test("invalidated drag start cancels its original click acquisition", () => {
  const app = fixture();
  let presses = 0;
  try {
    widgetKernel(app.source)
      .onPressEvent(() => {
        presses++;
      })
      .fileDragSource({
        paths: () => [],
        itemId: "furniture",
        onStart: () => {
          app.source.fileDragSource({ paths: () => [], itemId: "replacement" });
        },
      })
      .flush();
    app.pointer("down", 20);
    app.pointer("move", 30);
    app.pointer("up", 20);
    expect(presses).toBe(0);
    expect(app.trees[0].pointerLifetimes.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("drop cannot send old drag end to a replaced source callback", () => {
  const app = fixture();
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onDrop: () => {
        app.events.push("drop");
        app.source.fileDragSource({
          paths: () => [],
          itemId: "replacement",
          onEnd: () => {
            app.events.push("replacement-end");
          },
        });
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "drop"]);
  } finally {
    app.dispose();
  }
});

test("throwing target over cancels the exact drag and propagates its failure", () => {
  const app = fixture();
  const failure = new Error("over failed");
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onOver: () => {
        throw failure;
      },
      onLeave: () => {
        app.events.push("leave");
      },
    });
    app.pointer("down", 20);
    expect(() => app.pointer("move", 140)).toThrow(failure);
    expect(app.events).toEqual(["start", "leave", "end"]);
    expect(app.trees[0].pointerLifetimes.size).toBe(0);
    app.pointer("up", 140);
    expect(app.events).toHaveLength(3);
  } finally {
    app.dispose();
  }
});

test("source removal during over retires the drag without dropping", () => {
  const app = fixture();
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onOver: () => {
        app.mounts[0].dispose();
      },
      onLeave: () => {
        app.events.push("leave");
      },
      onDrop: () => {
        app.events.push("drop");
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    expect(app.events).toEqual(["start", "leave"]);
    expect(app.trees[0].pointerLifetimes.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("drop callback can acquire another drag on the same source", () => {
  const app = fixture();
  let reacquired = false;
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onDrop: () => {
        app.events.push("drop");
        if (!reacquired) {
          reacquired = true;
          app.pointer("down", 20);
          app.pointer("move", 140);
        }
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "drop", "start"]);
    expect(app.trees[0].pointerLifetimes.size).toBe(1);
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "drop", "start", "drop", "end"]);
    expect(app.trees[0].pointerLifetimes.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("secondary button release does not finish a primary file drag", () => {
  const app = fixture();
  try {
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.pointer("up", 140, 20, { button: 2, buttons: 1 });
    expect(app.events).toEqual(["start", "over:furniture::140,20", "over:furniture::140,20"]);
    app.pointer("up", 140);
    expect(app.events.slice(-2)).toEqual(["drop:furniture::140,20", "end"]);
  } finally {
    app.dispose();
  }
});

test("a higher non-target root occludes the lower file drop target", () => {
  const app = fixture(true);
  try {
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.pointer("up", 140);
    expect(app.events).toEqual(["start", "end"]);
  } finally {
    app.dispose();
  }
});

test("drag leave during source unmount cannot retire its replacement root", () => {
  const app = fixture();
  const original = app.trees[0];
  let replacement: SkiaTree | undefined;
  try {
    app.target.fileDropTarget({
      accepts: () => true,
      onLeave: () => {
        app.renderer.unmount(original);
        replacement = app.renderer.mount(
          app.source.snapshot(),
          original.target,
          original.events,
          original.inputs,
        );
      },
    });
    app.pointer("down", 20);
    app.pointer("move", 140);
    app.mounts[0].unmount();
    expect(original.stopped).toBe(true);
    expect(replacement).toBeDefined();
    expect(app.renderer.tree(app.source.id)).toBe(
      requireFixture(replacement, "skia-file-drag.test.ts:583: expected replacement"),
    );
    expect(
      requireFixture(replacement, "skia-file-drag.test.ts:584: expected replacement").stopped,
    ).toBe(false);
  } finally {
    if (replacement) app.renderer.unmount(replacement);
    app.dispose();
  }
});

test("external host files reach the topmost target once with exact bytes and point", () => {
  const app = fixture();
  try {
    const received: unknown[] = [];
    app.target.fileDropTarget({
      onDrop: () => {
        throw new Error("internal drop must not run");
      },
      onExternalDrop: (files, point) => {
        received.push({ files, point });
      },
    });
    const accept = app.renderer.holdFileDrop(150, 20).accept();
    expect(accept).not.toBeNull();
    const files = [
      { name: "é.bin", mime: "application/octet-stream", bytes: new Uint8Array([0, 255, 1]) },
    ];
    expect(requireFixture(accept, "skia-file-drag.test.ts:610: expected accept")(files)).toBe(true);
    expect(requireFixture(accept, "skia-file-drag.test.ts:611: expected accept")(files)).toBe(
      false,
    );
    expect(received).toEqual([{ files, point: { x: 150, y: 20 } }]);
  } finally {
    app.dispose();
  }
});

for (const invalidate of ["replacement", "unmount", "cancel", "next-drag"] as const)
  test(`pending external file read cannot deliver after ${invalidate}`, () => {
    const app = fixture();
    try {
      let drops = 0;
      const target = {
        onDrop() {},
        onExternalDrop() {
          drops++;
        },
      };
      app.target.fileDropTarget(target);
      const accept = requireFixture(
        app.renderer.holdFileDrop(150, 20).accept(),
        "skia-file-drag.test.ts:628: expected app.renderer.holdFileDrop(150, 20).accept()",
      );
      expect(accept).not.toBeNull();
      if (invalidate === "replacement") app.target.fileDropTarget({ ...target });
      if (invalidate === "unmount") app.mounts[1].dispose();
      if (invalidate === "cancel") app.renderer.cancelExternalFileDrag();
      if (invalidate === "next-drag") app.renderer.externalFileOver(150, 20);
      expect(accept([{ name: "a", mime: "text/plain", bytes: new Uint8Array() }])).toBe(false);
      expect(drops).toBe(0);
    } finally {
      app.dispose();
    }
  });

test("opaque roots and targets without external admission reject OS drops", () => {
  for (const blocked of [false, true]) {
    const app = fixture(blocked);
    try {
      if (blocked) app.target.fileDropTarget({ onDrop() {}, onExternalDrop() {} });
      expect(app.renderer.holdFileDrop(150, 20).accept()).toBeNull();
    } finally {
      app.dispose();
    }
  }
});

test("external drop coordinates stay logical at doubled display scale", () => {
  const app = fixture(false, 2);
  try {
    let point: unknown;
    app.target.fileDropTarget({
      onDrop() {},
      onExternalDrop(_files, at) {
        point = at;
      },
    });
    const accept = app.renderer.holdFileDrop(150, 35).accept();
    expect(accept).not.toBeNull();
    expect(
      requireFixture(
        accept,
        "skia-file-drag.test.ts:668: expected accept",
      )([{ name: "empty", mime: "application/octet-stream", bytes: new Uint8Array() }]),
    ).toBe(true);
    expect(point).toEqual({ x: 150, y: 35 });
  } finally {
    app.dispose();
  }
});

test("only leaving the desktop exports the prepared snapshot, retiring the internal gesture once", async () => {
  const app = fixture();
  try {
    const file = { name: "empty", mime: "application/octet-stream", bytes: new Uint8Array() };
    const second = {
      name: "binary",
      mime: "application/octet-stream",
      bytes: new Uint8Array([0, 255]),
    };
    const folder = { name: "Project", children: [second, { name: "empty-dir", children: [] }] };
    let exported = 0;
    let ended = 0;
    app.source.fileDragSource({
      paths: () => ["/Home/empty", "/Home/Project"],
      prepareExport: () => fixturePromise(() => ({ files: [file, folder], download: file })),
      onEnd() {
        ended++;
      },
    });
    app.trees[0].events({ type: "file-drag-prepare", id: app.source.id });
    await Promise.resolve();
    app.renderer.exportFile = (value) => {
      expect(value.files).toEqual([file, folder]);
      exported++;
      return true;
    };
    app.pointer("down", 20);
    app.pointer("move", 140);
    expect(exported).toBe(0);
    app.pointer("move", 310);
    expect(exported).toBe(1);
    expect(ended).toBe(1);
    app.pointer("up", 310);
    expect(exported).toBe(1);
    expect(ended).toBe(1);
  } finally {
    app.dispose();
  }
});

test("a refused export is reported once, only when the drag leaves the desktop, and the drag goes on", async () => {
  const app = fixture();
  try {
    const errors: string[] = [];
    let ended = 0;
    app.source.fileDragSource({
      paths: () => ["/Home/Alias"],
      prepareExport: () => fixturePromise(() => ({ refused: "Aliases can’t be exported." })),
      onExportError: (error) => errors.push((error as Error).message),
      onEnd() {
        ended++;
      },
    });
    app.trees[0].events({ type: "file-drag-prepare", id: app.source.id });
    await Promise.resolve();
    let exported = 0;
    app.renderer.exportFile = () => {
      exported++;
      return true;
    };
    app.pointer("down", 20);
    app.pointer("move", 140);
    expect(errors).toEqual([]);
    app.pointer("move", 310);
    app.pointer("move", 320);
    expect(errors).toEqual(["Aliases can’t be exported."]);
    expect(exported).toBe(0);
    expect(ended).toBe(0);
    app.pointer("up", 140);
    expect(ended).toBe(1);
    expect(errors).toHaveLength(1);
  } finally {
    app.dispose();
  }
});

test("a changed selection cannot export an earlier asynchronous snapshot", async () => {
  const app = fixture();
  try {
    let paths = ["/Home/first"];
    const snapshots: Array<
      (value: {
        files: { name: string; mime: string; bytes: Uint8Array }[];
        download: { name: string; mime: string; bytes: Uint8Array };
      }) => void
    > = [];
    app.source.fileDragSource({
      paths: () => paths,
      prepareExport: () => new Promise((resolve) => snapshots.push(resolve)),
    });
    app.trees[0].events({ type: "file-drag-prepare", id: app.source.id });
    paths = ["/Home/second"];
    app.trees[0].events({ type: "file-drag-prepare", id: app.source.id });
    const first = { name: "first", mime: "text/plain", bytes: new Uint8Array([1]) };
    const second = { name: "second", mime: "text/plain", bytes: new Uint8Array([2]) };
    snapshots[1]({ files: [second], download: second });
    await Promise.resolve();
    snapshots[0]({ files: [first], download: first });
    await Promise.resolve();
    expect(app.trees[0].events({ type: "file-drag-start", id: app.source.id })).toMatchObject({
      paths,
      export: { files: [second] },
    });
  } finally {
    app.dispose();
  }
});

test("a widget that allows file drops takes OS files as the paths the desktop imported", async () => {
  const imported: string[][] = [];
  // The desktop's host imports them (its externalFiles service).
  const desktop = recordingEnvironment(320, true, {
    host: {
      externalFiles: {
        import: (files) => {
          return fixturePromise(() => {
            const paths = files.map((file) => `/Home/Desktop/${file.name}`);
            imported.push(paths);
            return paths;
          });
        },
        reportError() {},
      },
    },
  });
  const app = fixture(false, 1, desktop.environment);
  try {
    const drops: { paths: string[]; x: number; y: number }[] = [];
    app.target
      .allowDrop()
      .dropFilter("files")
      .onDrop((e) => drops.push({ paths: e.paths, x: e.x, y: e.y }));
    const accept = app.renderer.holdFileDrop(150, 20).accept();
    expect(accept).not.toBeNull();
    expect(
      requireFixture(
        accept,
        "skia-file-drag.test.ts:808: expected accept",
      )([{ name: "a.txt", mime: "text/plain", bytes: new Uint8Array([97]) }]),
    ).toBe(true);
    for (let tick = 0; tick < 10 && !drops.length; tick++) await Bun.sleep(1);
    expect(imported).toEqual([["/Home/Desktop/a.txt"]]);
    // Where it landed, in the widget's own pixels (it sits at x = 100).
    expect(drops).toEqual([{ paths: ["/Home/Desktop/a.txt"], x: 50, y: 20 }]);
  } finally {
    app.dispose();
  }
  // Allowed before it was shown: it asks its host once it joins one.
  const early = fixture(false, 1, desktop.environment, (target) =>
    target.allowDrop().dropFilter("files"),
  );
  try {
    expect(early.renderer.holdFileDrop(150, 20).accept()).not.toBeNull();
  } finally {
    early.dispose();
    desktop.environment.dispose();
  }
  // A host with no importer (a sandbox), or none at all: outside files are refused.
  const sandbox = recordingEnvironment();
  for (const ui of [sandbox.environment, undefined]) {
    const bare = fixture(false, 1, ui);
    try {
      bare.target.allowDrop().dropFilter("files");
      expect(bare.renderer.holdFileDrop(150, 20).accept()).toBeNull();
    } finally {
      bare.dispose();
    }
  }
  sandbox.environment.dispose();
});

test("the machine's own files are offered to the host as they move, and end here once it takes them", () => {
  const app = fixture();
  try {
    let ended = 0;
    const offered: string[] = [];
    let read = 0;
    app.source.fileDragSource({
      paths: () => ["/home/a"],
      prepareExport() {
        read++;
        return Promise.resolve(null);
      },
      onEnd() {
        ended++;
      },
    });
    app.renderer.exportFile = () => false;
    app.renderer.dragPaths = (paths, x) => {
      offered.push(`${paths.join()}@${String(x)}`);
      return x > 200;
    };
    app.pointer("down", 20);
    app.pointer("move", 140);
    expect(ended).toBe(0);
    app.pointer("move", 210);
    app.pointer("move", 220);
    app.pointer("up", 140);
    expect(offered).toEqual(["/home/a@140", "/home/a@210"]);
    // Files handed on as they are, are never read: a press on a folder would
    // read all that is in it.
    expect(read).toBe(0);
    expect(ended).toBe(1);
    expect(app.events.filter((event) => event.startsWith("drop"))).toEqual([]);
  } finally {
    app.dispose();
  }
});

test("files dropped by path land where a drag from inside would, a copy when they are another program's", () => {
  const drops: string[] = [];
  const app = fixture(false, 1, undefined, (target) => {
    target.fileDropTarget({
      accepts: (paths) => paths.every((path) => path !== "/no"),
      dropEffect: "move",
      onDrop: (paths, point) => {
        drops.push(`${paths.join()} ${point.modifiers?.alt ? "copy" : "move"}`);
      },
    });
  });
  try {
    expect(app.renderer.holdFileDrop(140, 20).dropPaths(["/a", "/b"], false)).toBe(true);
    expect(app.renderer.holdFileDrop(140, 20).dropPaths(["/a"], true)).toBe(true);
    expect(app.renderer.holdFileDrop(140, 20).dropPaths(["/no"], false)).toBe(false);
    // Nothing there takes files.
    expect(app.renderer.holdFileDrop(20, 20).dropPaths(["/a"], false)).toBe(false);
    expect(drops).toEqual(["/a,/b move", "/a copy"]);
  } finally {
    app.dispose();
  }
});

test("files that come later land in the same folder, though its view was drawn anew", () => {
  const drops: string[] = [];
  const takes = (name: string, into: string) => ({
    into,
    onDrop: (paths: readonly string[]) => {
      drops.push(`${name} ${paths.join()}`);
    },
  });
  const app = fixture();
  try {
    app.target.fileDropTarget(null);
    const show = (name: string, into: string) => {
      const view = new Box().w(100).h(90);
      widgetKernel(view).fileDropTarget(takes(name, into));
      app.target.replaceChildren([new Box().w(100).h(10), view]);
      // (As at the end of the turn it was changed in.)
      widgetKernel(app.target).flush();
      return view;
    };
    const first = show("first", "/docs");
    const one = app.renderer.holdFileDrop(140, 20);
    const two = app.renderer.holdFileDrop(140, 20);
    expect([one.isThere(), one.dropPaths(["/a"], false)]).toEqual([true, true]);
    // The folder has one more, and its view is another.
    show("second", "/docs");
    first.dispose();
    expect([two.isThere(), two.dropPaths(["/b"], false)]).toEqual([true, true]);
    expect(drops).toEqual(["first /a", "second /b"]);
    // It shows another folder by then.
    const other = app.renderer.holdFileDrop(140, 20);
    const third = show("third", "/music");
    expect(other.isThere()).toBe(false);
    // The same view, told anew that it is the same folder's.
    const again = app.renderer.holdFileDrop(140, 20);
    widgetKernel(third).fileDropTarget(takes("fourth", "/music"));
    expect([again.isThere(), again.dropPaths(["/c"], false)]).toEqual([true, true]);
    expect(drops.at(-1)).toBe("fourth /c");
  } finally {
    app.dispose();
  }
});

test("files that come later land on what they were let go on, unless that is gone or shows something else", () => {
  const drops: string[] = [];
  const takes = (name: string) => ({
    accepts: () => true,
    onDrop: (paths: readonly string[]) => {
      drops.push(`${name} ${paths.join()}`);
    },
  });
  const app = fixture();
  try {
    app.target.fileDropTarget(takes("docs"));
    const held = app.renderer.holdFileDrop(140, 20);
    // Another drag goes on meanwhile.
    app.renderer.externalFileOver(20, 20);
    expect(held.isThere()).toBe(true);
    expect(held.dropPaths(["/a"], false)).toBe(true);
    expect(drops).toEqual(["docs /a"]);
    // The same view shows another folder by then.
    const changed = app.renderer.holdFileDrop(140, 20);
    app.target.fileDropTarget(takes("music"));
    expect(changed.isThere()).toBe(false);
    const gone = app.renderer.holdFileDrop(140, 20);
    expect(gone.isThere()).toBe(true);
    app.mounts[1].dispose();
    expect(gone.isThere()).toBe(false);
    expect(gone.dropPaths(["/b"], false)).toBe(false);
    expect(drops).toEqual(["docs /a"]);
    // Where nothing takes files there is nothing to change.
    expect(app.renderer.holdFileDrop(20, 200).isThere()).toBe(true);
  } finally {
    app.dispose();
  }
});
