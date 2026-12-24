// View a Wavefront OBJ as an ordinary document. MeshView owns its worker,
// orbit gesture and rendering; Viewer only loads the file and supplies chrome.
import { errorText } from "../../sdk/std/errors.ts";
import {
  Box,
  EmptyState,
  MeshView,
  StatusBar,
  Text,
  signal,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { readBlob } from "../../sdk/system/files.ts";

export function mountObjViewer(window: Window) {
  const {
    handle: { mesh, error, status },
  } = mountView(window, () => {
    const mesh = new MeshView()
      .grow()
      .minH(0)
      .camera(11.5)
      .orientation(0, 0.35)
      .material(0.85, 0.42, 0.28)
      .spin(0.6);
    const error = new EmptyState().hidden();
    const status = signal("Wavefront OBJ · Drag to orbit");
    const content = new Box().flexCol().grow().minH(0).child(mesh).child(error);
    // A model view has no tools of its own, so its slot starts empty and
    // draws no strip; Customize Toolbar can still add document commands.
    window.toolbar([], { id: "model" });
    window
      .fill()
      .minH(0)
      .child(content)
      .child(new StatusBar().child(new Text().selectable().bindText(status)));
    return { root: window, mesh, error, status };
  });
  let loadSeq = 0;
  function show(path: string, bytes: Uint8Array): void {
    mesh.obj(bytes);
    mesh.hidden(false);
    error.hidden();
    status.set(`${path.slice(path.lastIndexOf("/") + 1)} · ${bytes.length.toLocaleString()} bytes`);
  }
  return {
    /** Shows the file as another program left it. */
    async reload(path: string): Promise<void> {
      const seq = loadSeq;
      const bytes = new Uint8Array(await (await readBlob(path)).arrayBuffer());
      if (seq !== loadSeq) return;
      if (!bytes.length) throw new Error(`${path} is still being written`);
      show(path, bytes);
    },
    async loadPath(path: string): Promise<void> {
      const seq = ++loadSeq;
      status.set("Loading model…");
      try {
        const bytes = new Uint8Array(await (await readBlob(path)).arrayBuffer());
        if (seq !== loadSeq) return;
        show(path, bytes);
      } catch (failure) {
        if (seq !== loadSeq) return;
        mesh.hidden();
        error.text(`Couldn't open this OBJ — ${errorText(failure)}`).hidden(false);
        status.set("Couldn't open model");
      }
    },
    dispose(): void {
      loadSeq++;
    },
  };
}
