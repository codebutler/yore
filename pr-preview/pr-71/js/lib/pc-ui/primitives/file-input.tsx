// FileInput — native <input type=file>. `onPick` receives the picked File
// objects (distinct from pc-os/files.pickPath, which is VFS-aware). Returns an
// inert ElementSpec (see ./spec.ts for the sandbox invariant).
import type { ElementSpec, StyleObject, BoxController } from "../types.ts";

export interface FileInputProps {
  style?: StyleObject;
  class?: string;
  accept?: string;
  multiple?: boolean;
  // Receives the picked File objects. (Distinct from pc-os/files.pickPath,
  // which is VFS-aware.)
  onPick?: (files: File[]) => void;
  controllerRef?: (c: BoxController) => void;
}

export function FileInput(props: FileInputProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("input"), same attr allowlist (type/accept/
  // multiple, in that order, become attrs; style/class/controllerRef are handled
  // by buildSpec) — so the emitted spec is identical to the prior
  // `buildSpec("input", { ...props, type: "file" }, ["type","accept","multiple"])`.
  // `type` is forced to "file".
  const spec = (
    <input
      type="file"
      accept={props.accept}
      multiple={props.multiple}
      style={props.style}
      class={props.class}
      controllerRef={props.controllerRef}
    />
  ) as ElementSpec;
  // onPick is a host-realm callback (the impl wires it to `change`, projecting
  // the file list); it goes on the typed `host` channel, NOT `attrs`. So it is
  // attached after building the spec, never passed as a JSX attribute (which
  // would land it in `attrs`). The impl hides the element + exposes a trigger
  // via controllerRef.
  if (typeof props.onPick === "function") {
    spec.host = { ...spec.host, onPick: props.onPick };
  }
  return spec;
}
