import { Engine } from "../../../../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../../../apps/calc/view.ts";
import { Window } from "../../../../sdk/gui/internal/widgets/window.ts";
import type { createNativeSkiaFromBindings } from "../../../../sdk/platform/native/skia/objects.ts";
import type { SkiaLayoutProvider } from "../../../../sdk/platform/renderer/skia-renderer-core.ts";
import { SingleWindowPolicy } from "../../../renderer/single-window-policy.ts";
import {
  runStandaloneWindow,
  type StandaloneWindow,
} from "../../../../shell/platforms/macos-app/window.ts";

/** Calc keeps no appearance choices: it follows macOS's. */
const NO_STORED_APPEARANCE = {
  local: {
    get: () => null,
    set() {},
    delete() {},
    clear() {},
    entries: () => [],
  },
  onLocalChange: () => () => {},
};

export async function runCalc(
  native: ReturnType<typeof createNativeSkiaFromBindings>,
  layout: SkiaLayoutProvider,
  readAsset: (path: string) => Promise<ArrayBuffer>,
) {
  await runStandaloneWindow(native, layout, readAsset, {
    storage: NO_STORED_APPEARANCE,
    width: 320,
    height: 480,
    inset: 16,
    openLink() {
      throw new Error("Calc has no external link handler");
    },
    mount(environment) {
      const root = new Window({ frame: CALC_FRAME_OPTIONS });
      environment.mount(root);
      const policy = new SingleWindowPolicy(root);
      try {
        policy.restore();
        mountCalc(root, new Engine());
        return Promise.resolve<StandaloneWindow>({
          root,
          closed: () => policy.state.closed,
          requestClose: () => Promise.resolve(true),
          activate(active) {
            policy.setActive(active);
          },
          resize() {},
          restoreInputLead() {
            policy.restoreInputLead();
          },
          dispose() {
            policy.dispose();
          },
        });
      } catch (error) {
        policy.dispose();
        throw error;
      }
    },
  });
}
