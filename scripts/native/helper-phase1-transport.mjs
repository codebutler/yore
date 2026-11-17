import { z } from "zod";
import { nativeObject, callNativeMethod } from "./native-addon-call.mjs";

// N-API envelopes emitted by macos-helper/transport-addon.cc. Methods keep
// the original receiver because the addon unwraps its transport from this.
const eventSchema = z.discriminatedUnion("type", [
  z.looseObject({
    type: z.literal("hello"),
    session: z.bigint(),
    generation: z.bigint(),
    helperPid: z.number(),
  }),
  z.looseObject({ type: z.literal("shutdown-request"), reason: z.number() }),
  z.looseObject({ type: z.literal("protocol-error"), code: z.number() }),
  z.looseObject({ type: z.literal("eof") }),
]);
const statusSchema = z.looseObject({
  helloReceived: z.boolean(),
  helloAckSent: z.boolean(),
  eof: z.boolean(),
  queuedFrames: z.number(),
  queuedBytes: z.number(),
  closeOnExec: z.boolean(),
  session: z.bigint().optional(),
  generation: z.bigint().optional(),
});
/** @param {unknown} addon */
export function openPhase1Transport(addon) {
  const owner = nativeObject(addon, "Native phase-1 addon");
  const transport = nativeObject(
    callNativeMethod(owner, "openPhase1Transport", []),
    "Native phase-1 transport",
  );
  return {
    poll() {
      return z.array(eventSchema).parse(callNativeMethod(transport, "poll", []));
    },
    sendHelloAck() {
      z.undefined().parse(callNativeMethod(transport, "sendHelloAck", []));
    },
    /** @param {bigint} counter @param {bigint} nanoseconds */
    sendHeartbeat(counter, nanoseconds) {
      z.undefined().parse(callNativeMethod(transport, "sendHeartbeat", [counter, nanoseconds]));
    },
    /** @param {bigint} counter */
    sendShutdownAck(counter) {
      z.undefined().parse(callNativeMethod(transport, "sendShutdownAck", [counter]));
    },
    status() {
      return statusSchema.parse(callNativeMethod(transport, "status", []));
    },
    dispose() {
      z.undefined().parse(callNativeMethod(transport, "dispose", []));
    },
  };
}

/** Error code/stack are diagnostic data, including non-Error throws.
 * @param {unknown} error @param {string} key @returns {unknown} */
export function nativeErrorProperty(error, key) {
  return (typeof error === "object" && error !== null) || typeof error === "function"
    ? Reflect.get(error, key)
    : undefined;
}
