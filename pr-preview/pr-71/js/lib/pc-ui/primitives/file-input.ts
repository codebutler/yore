// FileInput — native <input type=file>. `onPick` receives the picked File
// objects (distinct from pc-os/files.pickPath, which is VFS-aware). Returns an
// inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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
  const p = { ...props, type: "file" } as Record<string, unknown>;
  const spec = buildSpec("input", p, ["type", "accept", "multiple"]);
  // onPick is a host-realm callback (the impl wires it to `change`, projecting
  // the file list); it goes on the typed `host` channel, NOT `attrs`. The impl
  // hides the element + exposes a trigger via controllerRef.
  if (typeof props.onPick === "function") {
    spec.host = { ...(spec.host ?? {}), onPick: props.onPick };
  }
  return spec;
}
