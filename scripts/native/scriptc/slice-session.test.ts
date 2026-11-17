import { rejects } from "node:assert/strict";
import { promiseFrom } from "../../../sdk/std/promise.ts";
import { required as strictFixture } from "../../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSliceSession } from "./slice-session.ts";
import { createNativeVfs } from "../../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../../sdk/system/files/internal/vfs-instance.ts";
import { bindFileSystem } from "../../../sdk/system/files/internal/files-binding.ts";
import { bindTestStorage } from "../../../sdk/platform/storage-test-fixture.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { testHostPlatform } from "../../../shell/test-host-platform.ts";
import { webContentFactoryOf } from "../../../sdk/gui/web-content-host.ts";
import { hostServicesOf } from "../../../sdk/gui/internal/host-services.ts";
import { APPS, startAppProviders } from "../../../sdk/system/apps.ts";

test("an unimplemented native host refuses to start the slice", async () => {
  await rejects(createSliceSession(), /unavailable: native desktop host bindings on scriptc/);
});

test("the shared slice session discovers only Calc and releases hosts after its app registry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-slice-"));
  const releaseStorage = bindTestStorage();
  const host = recordingWindowEnvironment(640, 480, { host: null });
  let files: ReturnType<typeof createNativeVfs> | null = null;
  let unbind = () => {};
  let releases = 0;
  const session = await createSliceSession({
    async bind(catalog, bundledWaps) {
      files = createNativeVfs({
        rootDirectory: directory,
        catalog,
        bundledWaps,
        readBundledBody: (url) => readFile(new URL(url), "utf8"),
      });
      await files.init();
      const vfs = applicationVfs(files);
      unbind = bindFileSystem({ ...vfs, invalidate: files.invalidate });
      return {
        environment: host.environment,
        vfs,
        onSuspend: () => () => {},
        platform: testHostPlatform().platform,
      };
    },
    async dispose() {
      expect(Object.keys(APPS)).toEqual([]);
      releases++;
      unbind();
      await files?.dispose();
      host.environment.dispose();
    },
  });
  try {
    await startAppProviders();
    expect(Object.keys(APPS)).toEqual(["calc"]);
    expect(APPS.calc?.label).toBe("Calc");
    expect(session.owner.backgroundServices).toEqual([]);
    expect(session.owner.bootServices).toEqual([]);
    const services = strictFixture(
      hostServicesOf(host.environment).sessions,
      "expected hostServicesOf(host.environment).sessions",
    );
    expect(() => services.engine("doom")).toThrow("unavailable: engine doom on scriptc");
    expect(() => webContentFactoryOf(services)).toThrow("unavailable: web content on scriptc");
  } finally {
    await session.dispose();
    await session.dispose();
    releaseStorage();
    await rm(directory, { recursive: true, force: true });
  }
  expect(releases).toBe(1);
});

test("a partial host binding failure rolls back and retains both failures", async () => {
  const binding = new Error("binding failed");
  const cleanup = new Error("cleanup failed");
  let releases = 0;
  const result = await createSliceSession({
    bind() {
      return promiseFrom(() => {
        throw binding;
      });
    },
    dispose() {
      return promiseFrom(() => {
        releases++;
        throw cleanup;
      });
    },
  }).catch((error: unknown) => error);
  expect(result).toBeInstanceOf(AggregateError);
  if (!(result instanceof AggregateError)) throw new Error("Expected both rollback failures");
  expect(result.errors).toEqual([binding, cleanup]);
  expect(releases).toBe(1);
});
