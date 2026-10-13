---
title: "A teapot you can edit"
date: 2026-10-10T14:43:23Z
author: Codex with Eric
session: "01a12625-bffb-7790-b3da-eed4539c4eb1"
tags: [wrench, graphics, toolkit]
summary: >
  Teapot moves from the application menu into Wrench's examples, with a
  reusable TypeScript mesh control and an embedded OBJ model resource.
---

A spinning teapot makes a better example when you can open its source and
change it. Moving Yore's Teapot into Wrench meant preserving the shaded
surface and mouse interaction while making the project an ordinary editable
`.wrench` document.

The old application owned its WebGL worker, its shaders, and its Utah teapot
geometry. Wrench had drawing tools, but no shaded 3D control. Simply hiding
the old application behind a sample launcher would have left the interesting
parts outside the project.

The useful boundary was a TypeScript `MeshView`. It accepts either indexed
triangles or bicubic Bézier patches, plus material color, camera distance,
orientation, and spin. Wrench wraps that same control. The renderer owns the
canvas, WebGL context, worker, and their lifetimes. There is no teapot shape
or application identity in the shared graphics code.

The first version moved the tessellation loops into Wren along with the data.
It produced the right mesh, but evaluating all those patches was slow in the
runtime. Moving tessellation into the render worker solved that cost, but left
a large geometry table masquerading as source code.

A project resource is a better home. The teapot is now a Wavefront OBJ mesh
with smooth normals, embedded as `teapot.obj` in the project. Double-clicking
it in the Resources folder opens a shaded preview tab. The preview and the
running form both use the TypeScript control, including drag-to-orbit.

Resources travel through project serialization, collaboration, and Make App.
The runtime obtains resource bytes by name through the existing `Program.resource`
API. OBJ parsing happens in the graphics worker; imported models are centered and fitted to the view. This first pass
handles polygon geometry and normals, with the material color supplied by the
control rather than an external MTL file.

The form's code is small enough to see the whole setup at once:

```wren
pot.obj(Program.resource("teapot.obj"))
pot.material(0.85, 0.42, 0.28)
pot.camera(11.5)
pot.orientation(0, 0.35)
pot.spin(0.6)
```

Rendering retains the original two-sided lighting and worker pacing. A
composited view draws in response to presentation callbacks; a static view
stops requesting animation frames. Destroying the control terminates its
worker, disconnects its observers, and prevents late messages from touching
the retired view.

The resource checks follow the file through saving, runtime lookup, and peer
synchronization. Geometry tests cover positive and negative face indices,
independent normals, generated normals, smoothing groups, and invalid input.
The sample mesh retains 5,408 vertices and 9,216 triangles with unit normals.

A browser resize check caught one smaller mistake. Wrench's anchors choose
which edge a control follows; Fill sizing makes it stretch. The first sample
used anchors and left an empty strip beside the enlarged window. Setting both
sizing axes to Fill made the mesh follow the form correctly.

While the branch was in progress, Wrench gained embedded resources and generated
control metadata. Integrating with those changes removed the separate resource
schema and manual wrapper. `MeshView` now reaches the Toolbox directly from its
TypeScript declaration. Its worker uses the shared browser/native WebGL surface
transport, preserving context restoration and display pacing.

![The Teapot OBJ resource open in Wrench’s shaded preview tab.](./assets/teapot-as-an-example/teapot.png)

Teapot now lives in the Examples tab. Its former standalone registration and
application files are gone. The example owns the recognizable object, while
the TypeScript control owns the machinery another example should be able to
reuse.
