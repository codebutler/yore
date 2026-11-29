import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import type {
  FileDragEntry,
  FileDragExport,
  FileDragSnapshot,
} from "../../platform/renderer/file-transfer-contract.ts";

function dragFile(value: unknown): value is FileDragExport {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "mime" in value &&
    typeof value.mime === "string" &&
    "bytes" in value &&
    value.bytes instanceof Uint8Array
  );
}

function dragEntry(value: unknown, ancestors: Set<object>): value is FileDragEntry {
  if (dragFile(value)) return true;
  if (
    typeof value !== "object" ||
    value === null ||
    ancestors.has(value) ||
    !("name" in value) ||
    typeof value.name !== "string" ||
    !("children" in value) ||
    !Array.isArray(value.children)
  )
    return false;
  ancestors.add(value);
  const valid = value.children.every((child: unknown) => dragEntry(child, ancestors));
  ancestors.delete(value);
  return valid;
}

function dragSnapshot(value: unknown): value is FileDragSnapshot {
  if (
    typeof value !== "object" ||
    value === null ||
    !("download" in value) ||
    !dragFile(value.download) ||
    !("files" in value) ||
    !Array.isArray(value.files)
  )
    return false;
  const ancestors = new Set<object>();
  return value.files.every((entry: unknown) => dragEntry(entry, ancestors));
}

/** A callback may discard an incidental result; only closed replies affect routing. */
export function isWidgetEventResponse(value: unknown): value is WidgetEventResponse {
  if (typeof value !== "object" || value === null || !("type" in value)) return false;
  switch (value.type) {
    case "ignored":
    case "prevent-default":
    case "stop-propagation":
    case "consume":
      return true;
    case "rich-text-url-policy":
      return "allowed" in value && typeof value.allowed === "boolean";
    case "rich-text-paste": {
      if (!("verdict" in value)) return false;
      const verdict = value.verdict;
      return (
        verdict === "default" ||
        verdict === "cancel" ||
        (typeof verdict === "object" &&
          verdict !== null &&
          (("insertText" in verdict && typeof verdict.insertText === "string") ||
            ("insertHtml" in verdict && typeof verdict.insertHtml === "string")))
      );
    }
    case "file-drag-start":
      return (
        "paths" in value &&
        Array.isArray(value.paths) &&
        value.paths.every((path: unknown) => typeof path === "string") &&
        (!("itemId" in value) || value.itemId === undefined || typeof value.itemId === "string") &&
        (!("exportRefused" in value) ||
          value.exportRefused === undefined ||
          value.exportRefused === true) &&
        "export" in value &&
        (value.export === null || dragSnapshot(value.export))
      );
    case "file-drop-over":
      return (
        "accepted" in value &&
        typeof value.accepted === "boolean" &&
        (!("targetRevision" in value) ||
          value.targetRevision === undefined ||
          typeof value.targetRevision === "number") &&
        "effect" in value &&
        (value.effect === "copy" ||
          value.effect === "move" ||
          value.effect === "link" ||
          value.effect === "none")
      );
    default:
      return false;
  }
}
