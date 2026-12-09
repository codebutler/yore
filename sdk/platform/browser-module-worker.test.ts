import { expect, test } from "bun:test";
import { shouldUseBlobModuleWorkerShim } from "./browser-module-worker.ts";

const controlled = { controller: {} as ServiceWorker } as unknown as ServiceWorkerContainer;
const uncontrolled = { controller: null } as unknown as ServiceWorkerContainer;

test("uses the Blob module-worker shim only on service-worker-controlled non-Gecko browsers", () => {
  const chrome =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
  const safari =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";
  const firefox =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:161.0) Gecko/20100101 Firefox/161.0";

  expect(shouldUseBlobModuleWorkerShim({ serviceWorker: uncontrolled, userAgent: chrome })).toBe(
    false,
  );
  expect(shouldUseBlobModuleWorkerShim({ serviceWorker: undefined, userAgent: chrome })).toBe(
    false,
  );
  expect(shouldUseBlobModuleWorkerShim({ serviceWorker: controlled, userAgent: chrome })).toBe(
    true,
  );
  expect(shouldUseBlobModuleWorkerShim({ serviceWorker: controlled, userAgent: safari })).toBe(
    true,
  );
  expect(shouldUseBlobModuleWorkerShim({ serviceWorker: controlled, userAgent: firefox })).toBe(
    false,
  );
});
