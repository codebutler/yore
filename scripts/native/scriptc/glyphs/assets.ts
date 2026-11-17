import { promiseFrom } from "../../../../sdk/std/promise.ts";
import { readFileSync } from "node:fs";
import { resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Actual checkout assets, independent of the process's working directory. */
export function nativeAssets(directory: string) {
  const root = resolve(directory);
  return {
    read(path: string, signal?: AbortSignal): Promise<Uint8Array> {
      return promiseFrom(() => {
        if (signal?.aborted) throw signal.reason;
        if (path.startsWith("data:")) {
          const comma = path.indexOf(",");
          if (comma < 0) throw new Error("Malformed asset data URL");
          const header = path.slice(5, comma);
          const payload = path.slice(comma + 1);
          return /;base64$/i.test(header)
            ? new Uint8Array(Buffer.from(payload, "base64"))
            : new TextEncoder().encode(decodeURIComponent(payload));
        }
        const file = path.startsWith("file:")
          ? fileURLToPath(path)
          : resolve(root, path.replace(/^\//, ""));
        const relation = relative(root, file);
        if (
          relation === ".." ||
          relation.startsWith(".." + sep) ||
          (/^\w+:/.test(path) && !path.startsWith("file:"))
        )
          throw new Error(`Asset is outside checkout: ${path}`);
        const bytes = readFileSync(file);
        if (signal?.aborted) throw signal.reason;
        return new Uint8Array(bytes);
      });
    },
  };
}
