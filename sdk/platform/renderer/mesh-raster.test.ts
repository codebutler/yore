import { describe, expect, test } from "bun:test";
import { meshCamera } from "./mesh-camera.ts";
import { createMeshRasterTarget, rasterizeMesh } from "./mesh-raster.ts";
import { parseObj } from "./obj-model.ts";
import type { MeshGeometry } from "./mesh-contract.ts";

const COLOR = [0.8, 0.5, 0.2] as const;

function pixel(target: ReturnType<typeof createMeshRasterTarget>, x: number, y: number) {
  const o = (y * target.width + x) * 4;
  return Array.from(target.pixels.subarray(o, o + 4));
}

/** A square in the z = `z` plane facing +z (towards the camera). */
function square(z: number, size = 1): MeshGeometry {
  return {
    positions: [-size, -size, z, size, -size, z, size, size, z, -size, size, z],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

describe("rasterizeMesh", () => {
  test("clears to opaque black where nothing is drawn", () => {
    const target = createMeshRasterTarget(16, 8);
    rasterizeMesh(
      target,
      { positions: [], normals: [], indices: [] },
      {
        ...meshCamera({ yaw: 0, pitch: 0, distance: 5 }, 0, 2),
        color: COLOR,
      },
    );
    expect(pixel(target, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(pixel(target, 15, 7)).toEqual([0, 0, 0, 255]);
  });

  test("fills a front-facing square at the centre and leaves the corners black", () => {
    const target = createMeshRasterTarget(64, 64);
    rasterizeMesh(target, square(0), {
      ...meshCamera({ yaw: 0, pitch: 0, distance: 5 }, 0, 1),
      color: COLOR,
    });
    const centre = pixel(target, 32, 32);
    // Lit: ambient plus the key light, never black; red over green over blue
    // as the colour says.
    expect(centre[0]).toBeGreaterThan(100);
    expect(centre[0]).toBeGreaterThan(centre[1] ?? 0);
    expect(centre[3]).toBe(255);
    expect(pixel(target, 1, 1)).toEqual([0, 0, 0, 255]);
  });

  test("a back face is lit from its own side (two-sided, as the shader)", () => {
    const target = createMeshRasterTarget(64, 64);
    // Turned half a revolution: the camera sees the square's back.
    rasterizeMesh(target, square(0), {
      ...meshCamera({ yaw: Math.PI, pitch: 0, distance: 5 }, 0, 1),
      color: COLOR,
    });
    expect(pixel(target, 32, 32)[0]).toBeGreaterThan(100);
  });

  test("the nearer surface wins whatever order the triangles come in", () => {
    const near = square(1, 0.5);
    const far: MeshGeometry = {
      ...square(-1, 2),
      // Facing the camera too, but tinted by colour only through lighting:
      // tell them apart by where they cover.
    };
    const both = (first: MeshGeometry, second: MeshGeometry): MeshGeometry => ({
      positions: [...first.positions, ...second.positions],
      normals: [...first.normals, ...second.normals],
      indices: [...first.indices, ...second.indices.map((i) => i + first.positions.length / 3)],
    });
    const view = { ...meshCamera({ yaw: 0, pitch: 0, distance: 6 }, 0, 1), color: COLOR };
    const a = createMeshRasterTarget(64, 64);
    const b = createMeshRasterTarget(64, 64);
    rasterizeMesh(a, both(near, far), view);
    rasterizeMesh(b, both(far, near), view);
    expect([...a.pixels]).toEqual([...b.pixels]);
    // The near square's depth is in front of the far one's at the centre.
    const centreDepth = a.depth[32 * 64 + 32] ?? 0;
    const edgeDepth = a.depth[32 * 64 + 6] ?? 0;
    expect(centreDepth).toBeLessThan(edgeDepth);
  });

  test("draws the shipped Teapot.obj into a silhouette inside the frame", async () => {
    const source = await Bun.file(new URL("../../../documents/teapot.obj", import.meta.url)).text();
    const mesh = parseObj(source);
    const target = createMeshRasterTarget(160, 120);
    const started = performance.now();
    rasterizeMesh(target, mesh, {
      ...meshCamera({ yaw: 0.3, pitch: 0.2, distance: 8 }, 0, 160 / 120),
      color: COLOR,
    });
    const elapsed = performance.now() - started;
    let lit = 0;
    for (let i = 0; i < target.pixels.length; i += 4) if ((target.pixels[i] ?? 0) > 0) lit++;
    expect(lit).toBeGreaterThan(160 * 120 * 0.1);
    expect(lit).toBeLessThan(160 * 120 * 0.8);
    // Nothing touches the frame's edge: the teapot is framed, not clipped.
    for (let x = 0; x < 160; x++) expect(pixel(target, x, 0)).toEqual([0, 0, 0, 255]);
    expect(elapsed).toBeLessThan(2000);
  });
});
