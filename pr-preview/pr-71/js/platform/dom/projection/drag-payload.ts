// Drag-payload projection (DOM target) — the sanitized DragPayload the renderer
// hands to drag/drop handlers. String/Blob data + inert file descriptors only,
// never element refs. effectAllowed/dropEffect write through synchronously
// (required for dragstart). The OS File objects are captured host-side; only
// inert descriptors + a host-run import cross into compartment code. HOST realm.
import type { DragPayload, DroppedFileInfo, EffectAllowed, DropEffect } from "/js/ui/types.ts";

// ── effectAllowed / dropEffect converters ────────────────────────────────────
// The DOM lib types DataTransfer.effectAllowed and .dropEffect as `string`, but
// the HTML spec constrains them to known literal values. Use typed Maps so the
// lookup returns the correctly-typed value directly — an out-of-spec UA string
// surfaces as `undefined` rather than a lie.
const EFFECT_ALLOWED_MAP = new Map<string, EffectAllowed>([
  ["none","none"], ["copy","copy"], ["move","move"], ["link","link"],
  ["copyMove","copyMove"], ["copyLink","copyLink"], ["linkMove","linkMove"],
  ["all","all"],
]);
function toEffectAllowed(v: string): EffectAllowed | undefined {
  return EFFECT_ALLOWED_MAP.get(v);
}

const DROP_EFFECT_MAP = new Map<string, DropEffect>([
  ["none","none"], ["copy","copy"], ["move","move"], ["link","link"],
]);
function toDropEffect(v: string): DropEffect | undefined {
  return DROP_EFFECT_MAP.get(v);
}

// Import OS files dropped onto the desktop into a VFS folder, via v1's
// classifier (host realm, browser-only). Lazy-loaded so this module stays
// headless-importable. The File objects stay HOST-side here — only the created
// VFS path strings cross back into the compartment.
async function importDroppedFiles(files: File[], destFolder: string): Promise<string[]> {
  const mod = await import("/legacy/external-drop.js");
  const extracted = files.map((file) => ({ file, handle: null }));
  const paths: string[] = await mod.importDropFilesInto(extracted, destFolder);
  return paths;
}

/**
 * Project the native DataTransfer into the sanitized {@link DragPayload}
 * (string/Blob data only — never element refs). `onAccept` fires when the
 * handler sets a non-"none" dropEffect — the app's signal that it accepts the
 * drop, so the renderer can preventDefault the dragover (HTML5 requires that for
 * `drop` to fire on the element).
 */
export function projectDragPayload(dt: DataTransfer | null, onAccept?: () => void): DragPayload {
  // Capture the OS File objects SYNCHRONOUSLY — a File reference survives past
  // the event, but the DataTransfer (and its FileList) does not. Held host-side;
  // only inert descriptors + a host-run import cross into compartment code.
  const droppedFiles: File[] = dt && dt.files.length ? Array.from(dt.files) : [];
  return {
    files: droppedFiles.map((f): DroppedFileInfo => ({ name: f.name, type: f.type, size: f.size })),
    importFilesTo: droppedFiles.length
      ? (destFolder: string): Promise<string[]> => importDroppedFiles(droppedFiles, destFolder)
      : undefined,
    // String data only — matches DragPayload's type. The native getData is
    // string-by-MIME, so a Blob written via items.add() could never be read back
    // through getData; Blob/File transfer waits for a future async `files`
    // accessor on the projection (see types.ts DragPayload note).
    setData(mime: string, data: string): void {
      dt?.setData(mime, data);
    },
    getData(mime: string): string | null {
      return dt ? dt.getData(mime) : null;
    },
    hasType(mime: string): boolean {
      return dt ? Array.from(dt.types).includes(mime) : false;
    },
    get types(): string[] {
      return dt ? Array.from(dt.types) : [];
    },
    get effectAllowed(): EffectAllowed | undefined {
      return dt ? toEffectAllowed(dt.effectAllowed) : undefined;
    },
    set effectAllowed(v: EffectAllowed | undefined) {
      if (dt && v) dt.effectAllowed = v;
    },
    get dropEffect(): DropEffect | undefined {
      return dt ? toDropEffect(dt.dropEffect) : undefined;
    },
    set dropEffect(v: DropEffect | undefined) {
      if (dt && v) {
        dt.dropEffect = v;
        if (v !== "none") onAccept?.();
      }
    },
  };
}
