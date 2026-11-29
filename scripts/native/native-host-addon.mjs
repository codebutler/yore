import { z } from "zod";
import { nativeObject, callNativeMethod } from "./native-addon-call.mjs";

/** @type {WeakMap<object,object>} */
const nativeReceivers = new WeakMap();

// The N-API values emitted by sdk/platform/native/macos-host/addon.mm.
const viewportSchema = z.looseObject({
  type: z.literal("viewport"),
  width: z.number(),
  height: z.number(),
  pixelWidth: z.number(),
  pixelHeight: z.number(),
  scale: z.number(),
});
const eventSchema = z.discriminatedUnion("type", [
  viewportSchema,
  z.looseObject({ type: z.literal("focus"), focused: z.boolean() }),
  z.looseObject({
    type: z.literal("pointer"),
    phase: z.enum(["move", "down", "up"]),
    x: z.number(),
    y: z.number(),
    button: z.number(),
    modifiers: z.number(),
  }),
  z.looseObject({
    type: z.literal("key"),
    phase: z.enum(["down", "up"]),
    key: z.string(),
    keyCode: z.number(),
    repeat: z.boolean(),
    modifiers: z.number(),
  }),
  z.looseObject({ type: z.literal("input-loss"), dropped: z.number() }),
  z.looseObject({ type: z.literal("close-request") }),
  z.looseObject({ type: z.literal("closed") }),
  z.looseObject({ type: z.literal("frame-due"), timestampMs: z.number() }),
]);
const statusSchema = z.looseObject({
  mainThread: z.boolean(),
  disposed: z.boolean(),
  visible: z.boolean(),
  presentedFrames: z.number(),
  droppedDiscreteEvents: z.number(),
  displayCallbacksAfterStop: z.number(),
  syntheticPerformWindowDragCallEntered: z.boolean(),
  syntheticPerformWindowDragCallExited: z.boolean(),
  windowResizeCount: z.number(),
  windowX: z.number().optional(),
  windowY: z.number().optional(),
});
const capabilitySchema = z.looseObject({
  firstResponderAccepted: z.boolean(),
  isFirstResponder: z.boolean(),
  textInputClientConformance: z.boolean(),
  textInputContextAvailable: z.boolean(),
  accessibilityViewElement: z.boolean(),
  accessibilityChildPublished: z.boolean(),
  accessibilityParentPublished: z.boolean(),
  accessibilityChildCount: z.number(),
  accessibilityChildRole: z.string(),
  accessibilityChildLabel: z.string(),
  classification: z.string(),
});
const lifecycleSchema = z.looseObject({
  activeHostRecords: z.number(),
  created: z.number(),
  explicitDisposals: z.number(),
  finalizedOnMain: z.number(),
  finalizedOffMain: z.number(),
  finalizerCallbacksPublished: z.number(),
  finalizerCallbacksCompleted: z.number(),
  drainedFinalizers: z.number(),
  lifecycleEventsDiscarded: z.number(),
  cleanupHookCalls: z.number(),
  cleanupHookRan: z.boolean(),
  ordering: z.array(z.string()),
});
/** @typedef {z.infer<typeof viewportSchema>} NativeHostViewport */
/** @typedef {z.infer<typeof eventSchema>} NativeHostEvent */
/** @typedef {{title?:string,width?:number,height?:number,simulateCreateFailure?:boolean,shutdownEvidencePath?:string}} NativeHostOptions */

/** @param {unknown} input */
function admitHost(input) {
  const receiver = nativeObject(input, "Native host");
  /** @param {string} operation @param {unknown[]} args */
  const invoke = (operation, args) => callNativeMethod(receiver, operation, args);
  const host = {
    poll() {
      return z.array(eventSchema).parse(invoke("poll", []));
    },
    status() {
      return statusSchema.parse(invoke("status", []));
    },
    /** @param {number} width @param {number} height */
    resize(width, height) {
      z.undefined().parse(invoke("resize", [width, height]));
    },
    requestClose() {
      z.undefined().parse(invoke("requestClose", []));
    },
    acceptClose() {
      z.undefined().parse(invoke("acceptClose", []));
    },
    /** @param {number} [holdMilliseconds] */
    armSyntheticWindowDragTracking(holdMilliseconds) {
      return z
        .looseObject({
          classification: z.string(),
          injection: z.string(),
          holdMilliseconds: z.number(),
        })
        .parse(
          invoke(
            "armSyntheticWindowDragTracking",
            holdMilliseconds === undefined ? [] : [holdMilliseconds],
          ),
        );
    },
    /** Storage reaches the native validator unchanged, including invalid-input fixtures.
     * @param {unknown} pixels @param {number} width @param {number} height @param {number} rowBytes */
    presentBgra(pixels, width, height, rowBytes) {
      z.undefined().parse(invoke("presentBgra", [pixels, width, height, rowBytes]));
    },
    captureViewPng() {
      return z.instanceof(Uint8Array).parse(invoke("captureViewPng", []));
    },
    probeNativeCapabilities() {
      return capabilitySchema.parse(invoke("probeNativeCapabilities", []));
    },
    dispose() {
      z.undefined().parse(invoke("dispose", []));
    },
  };
  nativeReceivers.set(host, receiver);
  return host;
}

/** @param {unknown} input */
export function admitNativeHostAddon(input) {
  const receiver = nativeObject(input, "Native host addon");
  return {
    /** @param {NativeHostOptions} [options] */
    createWindow(options) {
      return admitHost(
        callNativeMethod(receiver, "createWindow", options === undefined ? [] : [options]),
      );
    },
    lifecycleDiagnostics() {
      return lifecycleSchema.parse(callNativeMethod(receiver, "lifecycleDiagnostics", []));
    },
    drainFinalizedHosts() {
      return z.number().parse(callNativeMethod(receiver, "drainFinalizedHosts", []));
    },
  };
}

/** GC fixtures must observe the original N-API finalizer target. The WeakMap
 * is an ephemeron: it adds no receiver lifetime beyond the admitted wrapper.
 * @param {object} host */
export function nativeHostWeakReference(host) {
  const receiver = nativeReceivers.get(host);
  if (!receiver) throw new TypeError("GC probe host was not admitted by this addon boundary");
  return new WeakRef(receiver);
}
