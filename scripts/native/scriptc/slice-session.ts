import { promiseFrom } from "../../../sdk/std/promise.ts";
// S.1: the real desktop/Calc session graph. S.3/S.4 supply its native hosts;
// running this entry before then fails with the missing capability's name.
import { createDesktopSession } from "../desktop-composition.ts";
import type { DesktopHosts } from "../desktop-composition.ts";
import { composeDesktopHostServices } from "../../../shell/desktop-host-service-composition.ts";
import { NATIVE_APP_TABLE, NATIVE_BUNDLED_WAPS } from "../../../shell/native-app-table.ts";
import type { NativeFileCatalog } from "../../../sdk/system/apps/internal/native-file-volume.ts";
import type { BundledWap } from "../../../sdk/system/apps/internal/app-volumes.ts";
import {
  bindGeneratedBindingsSource,
  hasGeneratedBindingsSource,
} from "../../../sdk/wren/generated-bindings-source.ts";
import { sliceGeneratedBindings } from "./slice-wren-bindings.ts";

export function unavailable(seam: string): never {
  throw new Error(`unavailable: ${seam} on scriptc`);
}

/** Host construction owns storage/identity, file mounts, workers, Wasmtime,
 * native drawing, input, and the pump. It must bind those before returning;
 * the shared session owns only desktop policy and retained shell lifetime. */
export interface SliceHostBindings {
  bind(
    catalog: NativeFileCatalog,
    bundledWaps: readonly BundledWap[],
  ): Promise<
    Omit<
      DesktopHosts,
      "services" | "bundledWaps" | "bindEngines" | "backgroundServices" | "bootServices"
    >
  >;
  dispose(): Promise<void>;
}

/** No empty filesystem, fake renderer, or browser fallback stands in for
 * the native bindings. This is the first required host still to implement. */
export const SCRIPTC_HOSTS: SliceHostBindings = {
  bind: () => promiseFrom(() => unavailable("native desktop host bindings")),
  dispose: () => Promise.resolve(),
};

export async function createSliceSession(bindings: SliceHostBindings = SCRIPTC_HOSTS) {
  let releaseGeneratedBindings = () => {};
  try {
    const hosts = await bindings.bind(NATIVE_APP_TABLE, NATIVE_BUNDLED_WAPS);
    // An embedding/test realm may own its source already. Otherwise the
    // slice owns exactly the real adapters selected by this root.
    if (!hasGeneratedBindingsSource())
      releaseGeneratedBindings = bindGeneratedBindingsSource(sliceGeneratedBindings);
    const session = await createDesktopSession({
      ...hosts,
      bundledWaps: NATIVE_BUNDLED_WAPS,
      // Calc has none.
      bindEngines: () => () => {},
      // No background service is offered by the desktop/Calc slice.
      bootServices: [],
      backgroundServices: [],
      services: composeDesktopHostServices({
        engine: (kind) => unavailable(`engine ${kind}`),
        webContent: () => unavailable("web content"),
      }),
    });
    let disposal: Promise<void> | null = null;
    return {
      ...session,
      dispose: () =>
        (disposal ??= (async () => {
          const failures: unknown[] = [];
          try {
            await session.dispose();
          } catch (error) {
            failures.push(error);
          }
          try {
            await bindings.dispose();
          } catch (error) {
            failures.push(error);
          }
          releaseGeneratedBindings();
          if (failures.length === 1) throw failures[0];
          if (failures.length) throw new AggregateError(failures, "Scriptc slice shutdown failed");
        })()),
    };
  } catch (error) {
    try {
      await bindings.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Scriptc slice initialization failed");
    } finally {
      releaseGeneratedBindings();
    }
    throw error;
  }
}

if (import.meta.main) {
  const session = await createSliceSession();
  try {
    await session.boot({});
  } catch (error) {
    await session.dispose();
    throw error;
  }
}
