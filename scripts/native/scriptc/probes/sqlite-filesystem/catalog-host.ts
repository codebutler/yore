import { promiseFrom } from "../../../../../sdk/std/promise.ts";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCatalogVfs } from "../../../../../sdk/system/apps/internal/catalog-vfs.ts";
import { createSqliteUserFs } from "../../../../../sdk/system/files/internal/backends/sqlite-user-fs.ts";
import type { SqliteFileHost } from "../../../../../sdk/system/files/internal/backends/sqlite-host.ts";
import { NATIVE_APP_TABLE, NATIVE_BUNDLED_WAPS } from "../../../../../shell/native-app-table.ts";

/** Real persistent Home and the actual Calc catalog. This standalone probe
 * does not bind site-file reads or URL leases; accidentally needing either
 * fails visibly instead of returning fabricated data. */
export function createCatalogProbe(rootDirectory: string, host: SqliteFileHost) {
  return createCatalogVfs({
    userFs: createSqliteUserFs({ rootDirectory, host }),
    catalog: NATIVE_APP_TABLE,
    bundledWaps: NATIVE_BUNDLED_WAPS,
    readBundledBody: (url) => readFile(fileURLToPath(url), "utf8"),
    fileContent: {
      readSiteFile() {
        return promiseFrom(() => {
          throw new Error("unavailable: site-file reads in the standalone catalog probe");
        });
      },
      siteFileUrl() {
        throw new Error("unavailable: site-file reads in the standalone catalog probe");
      },
      createReadUrl() {
        throw new Error("unavailable: URL leases in the standalone catalog probe");
      },
    },
  });
}
