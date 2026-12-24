// Shaded solids (`MeshView`): Viewer's OBJ models, Wrench's Teapot and what is
// made with it. A worker of the app draws them on the processor
// (sdk/platform/renderer/mesh-raster.ts), since an app here has no WebGL yet.
//
// Every app reaches the toolkit's MeshView, so every app has this: it costs the
// names it imports, and the worker starts with the first solid shown.

import { bindMeshHost, hasMeshHost } from "../../../../sdk/gui/internal/mesh-host.ts";
import { createMeshHost } from "../../../../sdk/platform/renderer/mesh-host.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindMeshes: SingleAppBinding = () =>
  // A test's realm may have one of its own.
  hasMeshHost() ? () => {} : bindMeshHost(createMeshHost);
export default bindMeshes;
