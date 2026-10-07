import { createAngleContext } from "../../sdk/platform/native/webgl/context.ts";
import { createTeapotRenderer } from "../../apps/teapot/renderer.ts";

import { verifyAngleArtifacts } from "../../sdk/platform/native/webgl/artifacts.ts";

let context: ReturnType<typeof createAngleContext> | undefined;
let renderer: ReturnType<typeof createTeapotRenderer> | undefined;
self.onmessage = async (event) => {
  const message = event.data;
  try {
    if (message.type === "init") {
      if (context) throw new Error("Prototype already initialized");
      const directory = await verifyAngleArtifacts(message.angle);
      context = createAngleContext(message.library, directory);
      renderer = createTeapotRenderer(context.gl);
      postMessage({ type: "ready" });
    } else if (message.type === "draw") {
      if (!context || !renderer) throw new Error("Prototype is not initialized");
      context.begin(message.width, message.height);
      renderer.draw(message.width, message.height, message.spin, message.yaw, message.pitch);
      postMessage({ type: "frame", token: context.finish() });
    } else if (message.type === "dispose") {
      context?.dispose();
      context = undefined;
      renderer = undefined;
      self.onmessage = null;
      postMessage({ type: "disposed" });
    } else throw new Error("Unknown prototype operation");
  } catch (error) {
    postMessage({ type: "error", message: String(error) });
  }
};
