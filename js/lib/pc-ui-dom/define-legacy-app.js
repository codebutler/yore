// defineLegacyApp — pc-ui mount adapter for apps that haven't migrated
// to the declarative widget tree yet. Maps the legacy mountWindow
// `body` and `setup` callbacks onto pc-ui's `component`, so the app
// gets defineApp's lifecycle + shadow-root isolation + Solid root
// without rewriting its imperative buildBody / wireUp flow.
//
// The component renders a `display: contents` wrapper inside
// .pcui-app-body; the wrapper's ref callback inserts the legacy body
// node and runs setup(win, root) once both are in the DOM. Apps that
// need to expose openFile / openUrl / openPath / etc. can hand them
// back through the optional `expose(api)` callback — the wrapped
// create() spreads any returned object's methods onto the instance,
// matching the legacy module-level export pattern.

import { defineApp } from "./define-app.js";
import { activeWin } from "./active-win.js";
import { h } from "./renderer.js";

/**
 * @param {{
 *   id: string,
 *   title: string,
 *   styles?: any[],
 *   body: (() => Node | Promise<Node>) | Node,
 *   setup?: (win: HTMLElement, root: HTMLElement) => any,
 *   expose?: (instance: { show: any, hide: any, isVisible: any, onQuit: any })
 *     => Record<string, any> | undefined,
 *   [k: string]: any,
 * }} manifest
 */
export function defineLegacyApp(manifest) {
  const { body, setup, expose, ...rest } = manifest;

  let _setupResult = null;

  function LegacyComponent() {
    const win = activeWin.current;
    return h("div", {
      style: { display: "contents" },
      ref: async (host) => {
        const bodyResult = typeof body === "function" ? body() : body;
        const node = await Promise.resolve(bodyResult);
        if (node) host.appendChild(node);
        if (setup) _setupResult = await Promise.resolve(setup(win, host));
      },
    });
  }

  const factory = defineApp({ ...rest, component: LegacyComponent });

  return {
    create() {
      const inst = factory.create();
      const extras = expose ? expose(inst) || {} : {};
      return { ...inst, ...extras };
    },
  };
}
