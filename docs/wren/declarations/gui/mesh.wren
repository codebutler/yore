// import "gui/mesh" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A lit, perspective view of an arbitrary triangle mesh.
class MeshView is Widget {
  // Create an empty mesh view. Drag with the left button to orbit.
  construct new()

  // Continuous turntable speed in radians per second; zero stops it.
  spin as Num

  // Continuous turntable speed in radians per second; zero stops it.
  spin=(value as Num)

  // Distance from the origin. The camera uses a 36-degree field of view.
  camera as Num

  // Distance from the origin. The camera uses a 36-degree field of view.
  camera=(value as Num)

  // Load a Wavefront OBJ polygon mesh in the render worker. Geometry is
  // centered and fitted to the view; material libraries and textures are not
  // rendered.
  obj(source as Bytes) as MeshView

  // Replace the mesh. Input lists are copied; indices address xyz triples.
  mesh(positions as List(of Num), normals as List(of Num), indices as List(of Num)) as MeshView

  // Tessellate bicubic Bezier patches in the render worker. Patch indices are
  // one-based, sixteen per patch; segments must be an integer from 1 to 40.
  bezierPatches(controlPoints as List(of Num), patches as List(of Num), segments as Num) as MeshView

  // Material RGB components in the range zero to one.
  material(red as Num, green as Num, blue as Num) as MeshView

  // Turn around Y and tilt around X, in radians.
  orientation(yaw as Num, pitch as Num) as MeshView

  // Continuous turntable speed in radians per second; zero stops it.
  spin(radiansPerSecond as Num) as MeshView

  // The turntable speed in radians per second (0: still).
  getSpin() as Num

  // Distance from the origin. The camera uses a 36-degree field of view.
  camera(distance as Num) as MeshView

  // The camera's distance from the origin.
  getCamera() as Num
}
