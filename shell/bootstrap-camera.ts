import { bindCameraHost } from "../sdk/platform/camera.ts";
import { browserCameraHost } from "../sdk/platform/browser-camera.ts";

// The browser host's camera is getUserMedia. Binding it opens nothing: the
// camera (and its permission prompt) waits for a program to open it.
export const releaseCameraHost = bindCameraHost(browserCameraHost);
