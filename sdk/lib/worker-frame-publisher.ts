// Worker-side frame export for engine workers. The implementation sits in
// sdk/platform so the platform's own workers (MeshView's) can publish too.
export { workerFramePublisher, workerBitmapForwarder } from "../platform/worker-frame-publisher.ts";
