import "./bootstrap-input.ts";
// Register capture before the browser keyboard broker, preserving event order.
import { installMetaTracker } from "./meta-tracker.ts";
installMetaTracker();
