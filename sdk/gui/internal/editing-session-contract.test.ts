import { describe, expect, test } from "bun:test";
import {
  acceptEditingObservation,
  acceptEditingReplacementAck,
  beginEditingProtocol,
  createEditingSessionId,
  createMountedLifetime,
  createReplacementRequestId,
  endEditingProtocol,
  queueEditingReplacement,
  type EditingObservation,
  type EditingReplacementRequest,
  type EditingState,
} from "./editing-session-contract.ts";

const editingState = (text = "A😀B", revision = 0): EditingState => ({
  text,
  selection: { anchor: Math.min(1, text.length), focus: text.length },
  composing: null,
  revision,
});

describe("editing session contract", () => {
  test("bidi affinity is validated and participates in acknowledgment identity", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const initial = editingState("abc אבג xyz");
    for (const level of [-1, 7, 1.5, NaN])
      expect(() =>
        beginEditingProtocol(session, {
          ...initial,
          selection: { anchor: 4, focus: 4, bidi: { level, association: 0 } },
        }),
      ).toThrow("malformed");
    const request = createReplacementRequestId();
    const pending = queueEditingReplacement(beginEditingProtocol(session, initial), {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 0,
      text: initial.text,
      selection: { anchor: 4, focus: 4, bidi: { level: 1, association: 1 } },
      composition: "cancel",
      undo: "reset",
    });
    const accepted: EditingState = {
      ...initial,
      revision: 1,
      selection: { anchor: 4, focus: 4, bidi: { level: 1, association: 1 } },
    };
    const observed = acceptEditingObservation(pending, {
      type: "editing-state-observed",
      session,
      sequence: 1,
      state: accepted,
    }).state;
    expect(() =>
      acceptEditingReplacementAck(observed, {
        type: "editing-replacement-applied",
        session,
        request,
        revision: 1,
        sequence: 1,
        undo: "reset",
        state: {
          ...accepted,
          selection: { anchor: 4, focus: 4, bidi: { level: 0, association: -1 } },
        },
      }),
    ).toThrow("contradicts observed state");
    expect(
      acceptEditingReplacementAck(observed, {
        type: "editing-replacement-applied",
        session,
        request,
        revision: 1,
        sequence: 1,
        undo: "reset",
        state: accepted,
      }).semantic.selection,
    ).toEqual(accepted.selection);
  });

  test("selection and composition use UTF-16 offsets through update, commit, and cancel", () => {
    const session = createEditingSessionId(createMountedLifetime());
    let protocol = beginEditingProtocol(session, editingState());
    for (const [sequence, composing] of [
      [1, { start: 1, end: 3 }],
      [2, null],
      [3, { start: 1, end: 3 }],
      [4, null],
    ] as const) {
      const result = acceptEditingObservation(protocol, {
        type: "editing-state-observed",
        session,
        sequence,
        state: {
          ...editingState("A😀B", sequence),
          selection: { anchor: 1, focus: 3 },
          composing,
        },
      });
      expect(result.accepted).toBe(true);
      protocol = result.state;
    }
    expect(protocol.semantic.selection).toEqual({ anchor: 1, focus: 3 });
  });

  test("a real committed observation wins while an application replacement is pending", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const request = createReplacementRequestId();
    let protocol = beginEditingProtocol(session, editingState("old", 2));
    protocol = queueEditingReplacement(protocol, {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 2,
      text: "app",
      selection: { anchor: 3, focus: 3 },
      composition: "defer",
      undo: "preserve",
    });
    const observed = acceptEditingObservation(protocol, {
      type: "editing-state-observed",
      session,
      sequence: 1,
      state: { ...editingState("user", 3), selection: { anchor: 4, focus: 4 } },
    });
    expect(observed).toMatchObject({ accepted: true, publish: true });
    expect(observed.state.semantic.text).toBe("user");
    expect(() =>
      queueEditingReplacement(beginEditingProtocol(session, observed.state.semantic), {
        type: "editing-replacement-request",
        session,
        request: createReplacementRequestId(),
        baseRevision: 2,
        text: "stale",
        selection: { anchor: 0, focus: 0 },
        composition: "cancel",
        undo: "reset",
      }),
    ).toThrow("stale base revision");
  });

  test("a correlated replacement echo updates state without a second publication", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const request = createReplacementRequestId();
    let protocol = beginEditingProtocol(session, editingState("old", 1));
    const replacement: EditingReplacementRequest = {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 1,
      text: "new",
      selection: { anchor: 3, focus: 3 },
      composition: "cancel",
      undo: "reset",
    };
    protocol = queueEditingReplacement(protocol, replacement);
    const result = acceptEditingObservation(protocol, {
      type: "editing-state-observed",
      session,
      sequence: 1,
      replacement: request,
      state: { text: "new", selection: replacement.selection, composing: null, revision: 2 },
    });
    expect(result).toMatchObject({ accepted: true, publish: false });
    expect(result.state.pending?.request).toBe(request);
  });

  test("deferred replacements remain pending and applied acknowledgments record undo policy", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const request = createReplacementRequestId();
    let protocol = queueEditingReplacement(beginEditingProtocol(session, editingState("x", 4)), {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 4,
      text: "y",
      selection: { anchor: 1, focus: 1 },
      composition: "defer",
      undo: "preserve",
    });
    protocol = acceptEditingReplacementAck(protocol, {
      type: "editing-replacement-deferred",
      session,
      request,
      composingRevision: 4,
    });
    expect(protocol.pending?.request).toBe(request);
    protocol = acceptEditingReplacementAck(protocol, {
      type: "editing-replacement-applied",
      session,
      request,
      revision: 5,
      sequence: 1,
      state: { text: "y", selection: { anchor: 1, focus: 1 }, composing: null, revision: 5 },
      undo: "preserved",
    });
    expect(protocol.pending).toBeNull();
    expect(protocol.lastAcknowledgment).toMatchObject({ revision: 5, undo: "preserved" });
  });

  test("ack-first, observation-first, and duplicate replacement echoes stay suppressed", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const request = createReplacementRequestId();
    const replacement: EditingReplacementRequest = {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 0,
      text: "new",
      selection: { anchor: 3, focus: 3 },
      composition: "cancel",
      undo: "reset",
    };
    const echo = (sequence: number): EditingObservation => ({
      type: "editing-state-observed",
      session,
      sequence,
      replacement: request,
      state: { text: "new", selection: replacement.selection, composing: null, revision: 1 },
    });
    let state = queueEditingReplacement(
      beginEditingProtocol(session, editingState("old")),
      replacement,
    );
    state = acceptEditingReplacementAck(state, {
      type: "editing-replacement-applied",
      session,
      request,
      revision: 1,
      sequence: 1,
      state: echo(1).state,
      undo: "reset",
    });
    let observed = acceptEditingObservation(state, echo(1));
    expect(observed.accepted).toBe(false);
    observed = acceptEditingObservation(observed.state, echo(2));
    expect(observed).toMatchObject({ accepted: true, publish: false });

    const second = createReplacementRequestId();
    const secondRequest = { ...replacement, request: second };
    state = queueEditingReplacement(
      beginEditingProtocol(session, editingState("old")),
      secondRequest,
    );
    observed = acceptEditingObservation(state, { ...echo(1), replacement: second });
    expect(observed).toMatchObject({ accepted: true, publish: false });
    state = acceptEditingReplacementAck(observed.state, {
      type: "editing-replacement-applied",
      session,
      request: second,
      revision: 1,
      sequence: 1,
      state: { ...echo(1).state },
      undo: "reset",
    });
    expect(state.lastAcknowledgment?.request).toBe(second);
  });

  test("malformed state and contradictory acknowledgment evidence are rejected", () => {
    const session = createEditingSessionId(createMountedLifetime());
    expect(() =>
      beginEditingProtocol(session, {
        text: "x",
        selection: { anchor: 0, focus: 2 },
        composing: null,
        revision: 0,
      }),
    ).toThrow("malformed");
    let state = beginEditingProtocol(session, editingState("x"));
    expect(
      acceptEditingObservation(state, {
        type: "editing-state-observed",
        session,
        sequence: Number.NaN,
        state: editingState("x", 1),
      }).accepted,
    ).toBe(false);
    const request = createReplacementRequestId();
    state = queueEditingReplacement(state, {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 0,
      text: "y",
      selection: { anchor: 1, focus: 1 },
      composition: "cancel",
      undo: "preserve",
    });
    expect(() =>
      acceptEditingReplacementAck(state, {
        type: "editing-replacement-applied",
        session,
        request,
        revision: 1,
        sequence: 1,
        state: { text: "y", selection: { anchor: 1, focus: 1 }, composing: null, revision: 1 },
        undo: "reset",
      }),
    ).toThrow("undo policy");
  });

  test("a later replacement cannot turn an older tagged echo into user input", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const first = createReplacementRequestId();
    let state = queueEditingReplacement(beginEditingProtocol(session, editingState("a")), {
      type: "editing-replacement-request",
      session,
      request: first,
      baseRevision: 0,
      text: "b",
      selection: { anchor: 1, focus: 1 },
      composition: "cancel",
      undo: "reset",
    });
    state = acceptEditingReplacementAck(state, {
      type: "editing-replacement-applied",
      session,
      request: first,
      revision: 1,
      sequence: 1,
      state: { text: "b", selection: { anchor: 1, focus: 1 }, composing: null, revision: 1 },
      undo: "reset",
    });
    state = queueEditingReplacement(state, {
      type: "editing-replacement-request",
      session,
      request: createReplacementRequestId(),
      baseRevision: 1,
      text: "c",
      selection: { anchor: 1, focus: 1 },
      composition: "cancel",
      undo: "reset",
    });
    const late = acceptEditingObservation(state, {
      type: "editing-state-observed",
      session,
      replacement: first,
      sequence: 2,
      state: { text: "b", selection: { anchor: 1, focus: 1 }, composing: null, revision: 1 },
    });
    expect(late).toMatchObject({ accepted: true, publish: false });
    expect(late.state.pending?.text).toBe("c");
    const unknown = acceptEditingObservation(late.state, {
      type: "editing-state-observed",
      session,
      replacement: createReplacementRequestId(),
      sequence: 3,
      state: { text: "intruder", selection: { anchor: 0, focus: 0 }, composing: null, revision: 2 },
    });
    expect(unknown.accepted).toBe(false);
  });

  test("late acknowledgment settles without replacing a newer user observation", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const request = createReplacementRequestId();
    let state = queueEditingReplacement(beginEditingProtocol(session, editingState("old")), {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 0,
      text: "app",
      selection: { anchor: 3, focus: 3 },
      composition: "cancel",
      undo: "reset",
    });
    state = acceptEditingObservation(state, {
      type: "editing-state-observed",
      session,
      sequence: 3,
      state: { text: "user", selection: { anchor: 4, focus: 4 }, composing: null, revision: 2 },
    }).state;
    state = acceptEditingReplacementAck(state, {
      type: "editing-replacement-applied",
      session,
      request,
      sequence: 2,
      revision: 1,
      state: { text: "app", selection: { anchor: 3, focus: 3 }, composing: null, revision: 1 },
      undo: "reset",
    });
    expect(state.pending).toBeNull();
    expect(state.semantic.text).toBe("user");
    expect(state.lastSequence).toBe(3);
  });

  test("newer or equal-sequence acknowledgments cannot conceal revision rollback", () => {
    const session = createEditingSessionId(createMountedLifetime());
    const request = createReplacementRequestId();
    let state = queueEditingReplacement(beginEditingProtocol(session, editingState("old")), {
      type: "editing-replacement-request",
      session,
      request,
      baseRevision: 0,
      text: "app",
      selection: { anchor: 3, focus: 3 },
      composition: "cancel",
      undo: "reset",
    });
    state = acceptEditingObservation(state, {
      type: "editing-state-observed",
      session,
      sequence: 2,
      state: { text: "user", selection: { anchor: 4, focus: 4 }, composing: null, revision: 2 },
    }).state;
    const ack = {
      type: "editing-replacement-applied" as const,
      session,
      request,
      revision: 1,
      state: { text: "app", selection: { anchor: 3, focus: 3 }, composing: null, revision: 1 },
      undo: "reset" as const,
    };
    expect(() => acceptEditingReplacementAck(state, { ...ack, sequence: 3 })).toThrow("roll back");
    expect(() => acceptEditingReplacementAck(state, { ...ack, sequence: 2 })).toThrow(
      "contradicts observed state",
    );
  });

  test("stale sequence and late observations from disposed or remounted sessions are rejected", () => {
    const lifetime = createMountedLifetime();
    const oldSession = createEditingSessionId(lifetime);
    let old = beginEditingProtocol(oldSession, editingState());
    const first: EditingObservation = {
      type: "editing-state-observed",
      session: oldSession,
      sequence: 2,
      state: editingState("first", 1),
    };
    old = acceptEditingObservation(old, first).state;
    expect(
      acceptEditingObservation(old, { ...first, state: editingState("late", 2) }).accepted,
    ).toBe(false);
    old = endEditingProtocol(old);
    expect(
      acceptEditingObservation(old, { ...first, sequence: 3, state: editingState("disposed", 3) })
        .accepted,
    ).toBe(false);

    const remounted = beginEditingProtocol(
      createEditingSessionId(createMountedLifetime()),
      editingState(),
    );
    expect(acceptEditingObservation(remounted, { ...first, sequence: 4 }).accepted).toBe(false);
  });
});
