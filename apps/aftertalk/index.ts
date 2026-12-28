// AfterTalk — AppleTalk Chooser, AFP volume mounter & file browser, and
// AppleShare server manager on the sdk/gui toolkit.
// Thin lifecycle module: all UI lives in ./view.ts and state/ops in ./store.ts.

import { toolkitApp, type ToolkitAppContext } from "../../sdk/system/windows/toolkit.ts";
import { buildAfterTalkView, type AfterTalkView } from "./view.ts";

export function create(context: ToolkitAppContext) {
  return toolkitApp<AfterTalkView>(
    context,
    {
      app: "aftertalk",
      title: "AfterTalk",
      label: "AfterTalk",
      singleton: true,
      minimized: true,
      width: 860,
      height: 560,
      minWidth: 600,
      minHeight: 400,
    },
    (window) => buildAfterTalkView(window),
    {
      onShow: (view) => {
        void view.activate();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
