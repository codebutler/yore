// A DockLayout's Float: the panel moves into a tool window of the app's
// own, on the window system the app runs on. Given to an app whose code
// reaches DockLayout.

import { dockFloatHost } from "../../../dock-float-host.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindDockFloat: SingleAppBinding = (host) => host.provide("dockFloat", dockFloatHost());
export default bindDockFloat;
