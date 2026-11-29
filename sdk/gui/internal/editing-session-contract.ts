/** Internal protocol for one mounted text-editing lifetime. It specifies
 * ownership and correlation; it does not implement text editing. */

declare const mountedLifetimeBrand: unique symbol;
declare const editingSessionBrand: unique symbol;
declare const replacementBrand: unique symbol;

export interface MountedLifetime {
  readonly [mountedLifetimeBrand]: true;
}

export interface EditingSessionId {
  readonly [editingSessionBrand]: true;
  readonly lifetime: MountedLifetime;
}

export interface ReplacementRequestId {
  readonly [replacementBrand]: true;
}

export interface EditingSelection {
  /** UTF-16 code-unit offsets. Direction is derived from anchor and focus. */
  readonly anchor: number;
  readonly focus: number;
  /** Visual focus affinity. Levels match the existing selection engine's 0–6 range.
   * Association selects the preceding (-1) or following (1) run for a caret;
   * nonempty ranges derive association from their anchor/focus direction. */
  readonly bidi?: { readonly level: number; readonly association: -1 | 0 | 1 };
}

export const validEditingBidi = (bidi: unknown): bidi is EditingSelection["bidi"] =>
  bidi === undefined ||
  (bidi !== null &&
    typeof bidi === "object" &&
    "level" in bidi &&
    typeof bidi.level === "number" &&
    "association" in bidi &&
    Number.isInteger(bidi.level) &&
    bidi.level >= 0 &&
    bidi.level <= 6 &&
    (bidi.association === -1 || bidi.association === 0 || bidi.association === 1));

export const sameEditingSelection = (a: EditingSelection, b: EditingSelection): boolean =>
  a.anchor === b.anchor &&
  a.focus === b.focus &&
  a.bidi?.level === b.bidi?.level &&
  a.bidi?.association === b.bidi?.association;

export interface EditingRange {
  /** UTF-16 code-unit offsets, ordered start <= end. */
  readonly start: number;
  readonly end: number;
}

export interface EditingState {
  readonly text: string;
  readonly selection: EditingSelection;
  readonly composing: EditingRange | null;
  readonly revision: number;
}

export interface EditingObservation {
  readonly type: "editing-state-observed";
  readonly session: EditingSessionId;
  readonly sequence: number;
  /** A committed native fact. It is adopted even while a replacement is pending. */
  readonly state: EditingState;
  /** Present when applying a replacement caused this observation. */
  readonly replacement?: ReplacementRequestId;
}

export interface EditingReplacementRequest {
  readonly type: "editing-replacement-request";
  readonly session: EditingSessionId;
  readonly request: ReplacementRequestId;
  readonly baseRevision: number;
  readonly text: string;
  readonly selection: EditingSelection;
  readonly composition: "defer" | "cancel";
  readonly undo: "preserve" | "reset";
}

export type EditingReplacementAck =
  | {
      readonly type: "editing-replacement-applied";
      readonly session: EditingSessionId;
      readonly request: ReplacementRequestId;
      readonly revision: number;
      readonly sequence: number;
      readonly state: EditingState;
      readonly undo: "preserved" | "reset";
    }
  | {
      readonly type: "editing-replacement-deferred";
      readonly session: EditingSessionId;
      readonly request: ReplacementRequestId;
      readonly composingRevision: number;
    }
  | {
      readonly type: "editing-replacement-rejected";
      readonly session: EditingSessionId;
      readonly request: ReplacementRequestId;
      readonly reason: "stale-base-revision" | "session-ended";
      readonly currentRevision: number;
    };

export interface EditingProtocolState {
  readonly session: EditingSessionId;
  readonly lastSequence: number;
  readonly semantic: EditingState;
  /** Replacements are serialized within a session. */
  readonly pending: EditingReplacementRequest | null;
  /** Bounded correlation for ack-first and duplicate projection echoes. */
  readonly echoRequest: ReplacementRequestId | null;
  readonly lastAcknowledgment: EditingReplacementAck | null;
  readonly ended: boolean;
}

export type EditingProtocolResult =
  | { readonly accepted: false; readonly state: EditingProtocolState; readonly reason: "stale" }
  | {
      readonly accepted: true;
      readonly state: EditingProtocolState;
      /** False for a correlated projection echo; the semantic state is still adopted. */
      readonly publish: boolean;
    };

export const createMountedLifetime = (): MountedLifetime => Object.freeze({}) as MountedLifetime;

export const createEditingSessionId = (lifetime: MountedLifetime): EditingSessionId =>
  Object.freeze({ lifetime }) as EditingSessionId;

export const createReplacementRequestId = (): ReplacementRequestId =>
  Object.freeze({}) as ReplacementRequestId;

const validSelection = (selection: unknown, text: string): selection is EditingSelection =>
  selection !== null &&
  typeof selection === "object" &&
  "anchor" in selection &&
  typeof selection.anchor === "number" &&
  "focus" in selection &&
  typeof selection.focus === "number" &&
  Number.isInteger(selection.anchor) &&
  Number.isInteger(selection.focus) &&
  selection.anchor >= 0 &&
  selection.focus >= 0 &&
  selection.anchor <= text.length &&
  selection.focus <= text.length &&
  validEditingBidi("bidi" in selection ? selection.bidi : undefined);

const validRange = (range: unknown, text: string): range is EditingRange | null =>
  range === null ||
  (typeof range === "object" &&
    "start" in range &&
    typeof range.start === "number" &&
    "end" in range &&
    typeof range.end === "number" &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.start <= range.end &&
    range.end <= text.length);

const validCounter = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
export const validEditingState = (state: unknown): state is EditingState =>
  state !== null &&
  typeof state === "object" &&
  "text" in state &&
  typeof state.text === "string" &&
  "revision" in state &&
  typeof state.revision === "number" &&
  validCounter(state.revision) &&
  "selection" in state &&
  validSelection(state.selection, state.text) &&
  "composing" in state &&
  validRange(state.composing, state.text);

export const beginEditingProtocol = (
  session: EditingSessionId,
  semantic: EditingState,
): EditingProtocolState => {
  if (!validEditingState(semantic)) throw new Error("initial editing state is malformed");
  return {
    session,
    semantic,
    lastSequence: -1,
    pending: null,
    echoRequest: null,
    lastAcknowledgment: null,
    ended: false,
  };
};

export function queueEditingReplacement(
  state: EditingProtocolState,
  request: EditingReplacementRequest,
): EditingProtocolState {
  if (state.ended || request.session !== state.session)
    throw new Error("editing replacement targets an inactive mounted session");
  if (state.pending) throw new Error("editing replacement must be serialized");
  if (!validCounter(request.baseRevision))
    throw new Error("editing replacement revision is invalid");
  if (request.baseRevision !== state.semantic.revision)
    throw new Error("editing replacement has a stale base revision");
  if (!validSelection(request.selection, request.text))
    throw new Error("editing replacement selection is outside its UTF-16 text");
  return { ...state, pending: request };
}

export function acceptEditingObservation(
  state: EditingProtocolState,
  observation: EditingObservation,
): EditingProtocolResult {
  if (
    state.ended ||
    observation.session !== state.session ||
    !validCounter(observation.sequence) ||
    observation.sequence <= state.lastSequence ||
    (observation.replacement !== undefined &&
      observation.replacement !== state.pending?.request &&
      observation.replacement !== state.echoRequest) ||
    !validEditingState(observation.state) ||
    observation.state.revision < state.semantic.revision
  )
    return { accepted: false, state, reason: "stale" };

  const echo =
    observation.replacement !== undefined &&
    (observation.replacement === state.pending?.request ||
      observation.replacement === state.echoRequest);
  return {
    accepted: true,
    publish: !echo,
    state: {
      ...state,
      lastSequence: observation.sequence,
      semantic: observation.state,
      pending: state.pending,
    },
  };
}

export function acceptEditingReplacementAck(
  state: EditingProtocolState,
  ack: EditingReplacementAck,
): EditingProtocolState {
  const request = state.pending;
  if (state.ended || ack.session !== state.session || request?.request !== ack.request)
    return state;
  if (ack.type === "editing-replacement-applied") {
    if (
      !validCounter(ack.revision) ||
      ack.revision <= request.baseRevision ||
      ack.revision !== ack.state.revision ||
      !validCounter(ack.sequence) ||
      !validEditingState(ack.state)
    )
      throw new Error("editing replacement acknowledgment revision is invalid");
    const expectedUndo = request.undo === "preserve" ? "preserved" : "reset";
    if (ack.undo !== expectedUndo)
      throw new Error("editing replacement acknowledgment contradicts undo policy");
    if (
      ack.sequence === state.lastSequence &&
      (ack.state.text !== state.semantic.text ||
        ack.state.revision !== state.semantic.revision ||
        !sameEditingSelection(ack.state.selection, state.semantic.selection) ||
        ack.state.composing?.start !== state.semantic.composing?.start ||
        ack.state.composing?.end !== state.semantic.composing?.end)
    )
      throw new Error("editing replacement acknowledgment contradicts observed state");
    if (ack.sequence > state.lastSequence && ack.state.revision < state.semantic.revision)
      throw new Error("editing replacement acknowledgment would roll back semantic state");
    if (ack.sequence < state.lastSequence)
      return { ...state, pending: null, echoRequest: ack.request, lastAcknowledgment: ack };
    return {
      ...state,
      semantic: ack.state,
      lastSequence: ack.sequence,
      pending: null,
      echoRequest: ack.request,
      lastAcknowledgment: ack,
    };
  }
  if (ack.type === "editing-replacement-deferred") {
    if (request.composition !== "defer" || !validCounter(ack.composingRevision))
      throw new Error("editing replacement deferral contradicts composition policy");
    return { ...state, lastAcknowledgment: ack };
  }
  if (!validCounter(ack.currentRevision))
    throw new Error("editing replacement rejection revision is invalid");
  return { ...state, pending: null, echoRequest: null, lastAcknowledgment: ack };
}

export const endEditingProtocol = (state: EditingProtocolState): EditingProtocolState => ({
  ...state,
  pending: null,
  echoRequest: null,
  ended: true,
});
