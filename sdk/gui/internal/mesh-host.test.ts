import { expect, test } from "bun:test";
import { bindMeshHost, createMeshHost, type MeshHostFactory } from "./mesh-host.ts";

// Binding lifetime is separate from any mesh already created by that host.
// A late release from an old desktop must not clear a newer desktop binding.
test("mesh binding rejects replacement and releases only its own lifetime", async () => {
  let created = 0;
  let disposed = 0;
  const factory: MeshHostFactory = () => {
    created++;
    return {
      update() {},
      resize() {},
      frameDue() {},
      run() {},
      dispose() {
        disposed++;
      },
    };
  };
  const create = () =>
    createMeshHost(
      { type: "canvas-worker-transfer", width: 10, height: 20, displayPaced: true },
      { geometry: { obj: "" }, color: [1, 1, 1], yaw: 0, pitch: 0, spin: 0, distance: 4 },
      10,
      20,
      1,
      () => {},
      () => {},
    );
  expect(create).toThrow("MeshView needs a desktop renderer");
  const release = bindMeshHost(factory);
  let mesh: ReturnType<MeshHostFactory> | undefined;
  try {
    expect(() => bindMeshHost(factory)).toThrow("Mesh host already bound");
    mesh = create();
    expect(created).toBe(1);
  } finally {
    release();
  }
  expect(create).toThrow("MeshView needs a desktop renderer");
  expect(disposed).toBe(0);
  const firstDisposal = mesh.dispose();
  if (firstDisposal) await firstDisposal;
  expect(disposed).toBe(1);
  const releaseNext = bindMeshHost(factory);
  try {
    release();
    const secondDisposal = create().dispose();
    if (secondDisposal) await secondDisposal;
    expect(created).toBe(2);
    expect(disposed).toBe(2);
  } finally {
    releaseNext();
  }
  expect(create).toThrow("MeshView needs a desktop renderer");
});
