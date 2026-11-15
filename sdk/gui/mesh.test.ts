import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { MeshView } from "./mesh.ts";
import { bindMeshHost, type MeshHostFactory } from "./internal/mesh-host.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { builtinControlType } from "../wren/runtime/controls/registry.ts";

const positions = [-1, -1, 0, 1, -1, 0, 0, 1, 0];
const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1];

test("invalid geometry and camera values are rejected", () => {
  const view = new MeshView().mesh(positions, normals, [0, 1, 2]);

  expect(() => view.mesh(positions, normals, [0, 1, 3])).toThrow("index outside");
  expect(() => view.mesh(positions, [0, 1], [0, 1, 2])).toThrow("matching normals");
  expect(() => view.mesh([NaN, ...positions.slice(1)], normals, [0, 1, 2])).toThrow("finite");
  expect(() => view.camera(0)).toThrow("distance");
  expect(() => view.spin(Infinity)).toThrow("finite");
  expect(() => view.material(2, 0, 0)).toThrow("between");
});

test("Wrench wraps the same TypeScript MeshView in design and run modes", () => {
  const meshview = requiredFixtureValue(
    builtinControlType("MeshView"),
    'Wrench wraps the same TypeScript MeshView in design and run modes requires builtinControlType("MeshView")',
  );
  for (const mode of ["design", "run"] as const) {
    const control = meshview.build(mode, meshview.defaultProps("meshView1"));
    expect(control.widget).toBeInstanceOf(MeshView);
    control.dispose();
  }
});

test("Bezier patches reject unsafe tessellation", () => {
  const view = new MeshView();
  const points = [0, 0, 0];
  const patches = Array.from({ length: 16 }, () => 1);
  view.bezierPatches(points, patches, 12);
  expect(() => view.bezierPatches([0, 0, 0], patches, 0)).toThrow("segments");
  expect(() => view.bezierPatches([0, 0, 0], patches, 41)).toThrow("segments");
  expect(() => view.bezierPatches([0, 0, 0], [0, ...patches.slice(1)], 4)).toThrow("indices");
  expect(() =>
    view.bezierPatches(
      [0, 0, 0],
      Array.from({ length: 16 * 40 }, () => 1),
      40,
    ),
  ).toThrow("65536");
});

// A real mounted widget with only its worker transport replaced. Its owning
// environment must retain asynchronous termination even after the tree dies.
function mountMesh(factory: MeshHostFactory) {
  const releaseHost = bindMeshHost(factory);
  const host = recordingEnvironment();
  host.renderer.commandResults.push(
    { type: "rect", rect: { left: 0, top: 0, right: 64, bottom: 48, width: 64, height: 48 } },
    {
      type: "canvas-transfer",
      transfer: { type: "canvas-worker-transfer", width: 64, height: 48, displayPaced: true },
    },
  );
  const view = new MeshView();
  host.environment.mount(view);
  host.scheduler.flush();
  return { ...host, view, releaseHost };
}

test("Mesh disposal terminates immediately, awaits retirement and ignores stale callbacks", async () => {
  let release: () => void = () => {
    throw new Error("Mesh retirement barrier is not installed");
  };
  const completion = new Promise<void>((resolve) => {
    release = resolve;
  });
  let disposals = 0;
  const callbacks: { failed?: (message: string) => void; committed?: () => void } = {};
  const host = mountMesh((_transfer, _scene, _width, _height, _dpr, committed, failed) => {
    callbacks.failed = failed;
    callbacks.committed = committed;
    failed("startup message");
    return {
      update() {},
      resize() {},
      frameDue() {},
      run() {},
      dispose() {
        disposals++;
        return completion;
      },
    };
  });
  try {
    const error = requiredFixtureValue(host.view.childNodes[1], "Mesh error widget");
    expect(widgetKernel(error).state.content.text).toBe("startup message");
    host.view.dispose();
    expect(disposals).toBe(1);
    requiredFixtureValue(callbacks.failed, "Mesh failure callback")("stale message");
    requiredFixtureValue(callbacks.committed, "Mesh commit callback")();
    expect(widgetKernel(error).state.content.text).toBe("startup message");
    let settled = false;
    const retirement = host.environment.retirement.settled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await retirement;
    expect(settled).toBe(true);
  } finally {
    release();
    host.environment.dispose();
    await host.environment.retirement.settled();
    host.releaseHost();
  }
});

test("Mesh registers a failed host retirement only once and preserves its error identity", async () => {
  const failure = new Error("original termination failure");
  const completion = Promise.reject(failure);
  const host = mountMesh(
    (_transfer, _scene, _width, _height, _dpr, _committed, _failed, retire) => {
      retire(completion);
      return {
        update() {},
        resize() {},
        frameDue() {},
        run() {},
        dispose() {
          return completion;
        },
      };
    },
  );
  try {
    host.view.dispose();
    const received: unknown = await host.environment.retirement.settled().then(
      () => null,
      (error: unknown) => error,
    );
    expect(received).toBe(failure);
  } finally {
    host.environment.dispose();
    host.releaseHost();
  }
});

test("Mesh startup failure still owns termination before a host can be returned", async () => {
  const failure = new Error("original startup failure");
  let release: () => void = () => {
    throw new Error("Mesh startup barrier is not installed");
  };
  const completion = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = mountMesh(
    (_transfer, _scene, _width, _height, _dpr, _committed, _failed, retire) => {
      retire(completion);
      throw failure;
    },
  );
  try {
    const error = requiredFixtureValue(host.view.childNodes[1], "Mesh startup error widget");
    expect(widgetKernel(error).state.content.text).toBe(String(failure));
    host.view.dispose();
    let settled = false;
    const retirement = host.environment.retirement.settled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await retirement;
    expect(settled).toBe(true);
  } finally {
    release();
    host.environment.dispose();
    await host.environment.retirement.settled();
    host.releaseHost();
  }
});
