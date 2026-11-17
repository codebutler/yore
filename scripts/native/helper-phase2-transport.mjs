import { z } from "zod";
import { nativeObject as object, callNativeMethod as invoke } from "./native-addon-call.mjs";
import { admitNativeInputBatch } from "../../sdk/platform/native/native-desktop-value-adapter.ts";

// This is the N-API boundary implemented in
// sdk/platform/native/macos-helper/phase2-pattern-addon.cc. Keep its receiver:
// native methods use napi_unwrap(this), including methods with no arguments.
export const surfaceOfferSchema = z.looseObject({
  type: z.literal("surface-offer"),
  generation: z.bigint(),
  geometryRevision: z.bigint(),
  width: z.number(),
  height: z.number(),
  rowBytes: z.number(),
  mappingBytes: z.bigint(),
  scale: z.number(),
});
const eventSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("hello"), session: z.bigint(), helperPid: z.number() }),
  surfaceOfferSchema,
  z.looseObject({
    type: z.literal("frame-release"),
    generation: z.bigint(),
    sequence: z.bigint(),
    slot: z.number(),
    disposition: z.number(),
  }),
  z.looseObject({ type: z.literal("retire-request"), generation: z.bigint(), reason: z.number() }),
  z.looseObject({ type: z.literal("surface-retire"), generation: z.bigint() }),
  z.looseObject({
    type: z.literal("surface-rejected"),
    generation: z.bigint(),
    reason: z.string(),
  }),
  z.looseObject({ type: z.literal("shutdown-request"), reason: z.number() }),
  z.looseObject({ type: z.literal("fixture-idle-begin"), generation: z.bigint() }),
  z.looseObject({ type: z.literal("fixture-invalidate"), generation: z.bigint() }),
  z.looseObject({ type: z.literal("eof") }),
]);
const acceptance = z.discriminatedUnion("accepted", [
  z.looseObject({ accepted: z.literal(true) }),
  z.looseObject({ accepted: z.literal(false), reason: z.literal("backpressured") }),
]);
const rejection = z.discriminatedUnion("rejected", [
  z.looseObject({ rejected: z.literal(true) }),
  z.looseObject({ rejected: z.literal(false), reason: z.literal("backpressured") }),
]);
const commit = z.discriminatedUnion("accepted", [
  z.looseObject({
    accepted: z.literal(true),
    slot: z.number(),
    checksum: z.bigint(),
    copyNanoseconds: z.bigint(),
  }),
  z.looseObject({ accepted: z.literal(false), reason: z.literal("backpressured") }),
]);
const status = z.looseObject({
  mappedGenerations: z.number(),
  mappedBytes: z.bigint(),
  queuedFrames: z.number(),
  pendingCommits: z.number(),
  pendingLifecycle: z.number(),
  inputRecovering: z.boolean(),
  inputLive: z.boolean(),
  eof: z.boolean(),
});

/** @param {unknown} input */
export function admitPhase2Event(input) {
  const header = z.object({ type: z.string() }).parse(input);
  return header.type === "native-input-batch"
    ? admitNativeInputBatch(input)
    : eventSchema.parse(input);
}

/** @param {unknown} addon */
export function openPhase2PatternTransport(addon) {
  const owner = object(addon, "Native helper addon");
  const transport = object(
    invoke(owner, "openPhase2PatternTransport", []),
    "Native pattern transport",
  );
  return {
    poll() {
      return z
        .array(z.unknown())
        .parse(invoke(transport, "poll", []))
        .map(admitPhase2Event);
    },
    sendHelloAck() {
      z.undefined().parse(invoke(transport, "sendHelloAck", []));
    },
    /** @param {bigint} counter @param {bigint} monotonicNanoseconds */
    sendHeartbeat(counter, monotonicNanoseconds) {
      z.undefined().parse(invoke(transport, "sendHeartbeat", [counter, monotonicNanoseconds]));
    },
    /** @param {bigint} generation */
    acceptSurface(generation) {
      return acceptance.parse(invoke(transport, "acceptSurface", [generation]));
    },
    /** @param {bigint} generation */
    rejectSurface(generation) {
      return rejection.parse(invoke(transport, "rejectSurface", [generation]));
    },
    /** Arguments reach the native validator unchanged, including deliberately
     * invalid storage/layout inputs used by the argument-rejection probes.
     * @param {bigint} generation @param {bigint} sequence @param {unknown} pixels
     * @param {number} width @param {number} height @param {number} rowBytes */
    commitBgraFrame(generation, sequence, pixels, width, height, rowBytes) {
      return commit.parse(
        invoke(transport, "commitBgraFrame", [
          generation,
          sequence,
          pixels,
          width,
          height,
          rowBytes,
        ]),
      );
    },
    /** @param {1|2|4} stage @param {1|2|3} semanticState
     * @param {bigint} generation @param {bigint} geometryRevision @param {bigint} sequence */
    commitCatalogFixtureCheckpoint(stage, semanticState, generation, geometryRevision, sequence) {
      return acceptance.parse(
        invoke(transport, "commitCatalogFixtureCheckpoint", [
          stage,
          semanticState,
          generation,
          geometryRevision,
          sequence,
        ]),
      );
    },
    enableNativeInputObservations() {
      z.undefined().parse(invoke(transport, "enableNativeInputObservations", []));
    },
    /** @param {bigint} revision @param {bigint} generation */
    activateInputGeometry(revision, generation) {
      return acceptance.parse(invoke(transport, "activateInputGeometry", [revision, generation]));
    },
    /** @param {bigint} token */
    acknowledgeInputResync(token) {
      return acceptance.parse(invoke(transport, "acknowledgeInputResync", [token]));
    },
    /** @param {bigint} heartbeat */
    sendShutdownAck(heartbeat) {
      z.undefined().parse(invoke(transport, "sendShutdownAck", [heartbeat]));
    },
    /** @returns {z.infer<typeof status>} */
    status() {
      return status.parse(invoke(transport, "status", []));
    },
    dispose() {
      z.undefined().parse(invoke(transport, "dispose", []));
    },
  };
}
