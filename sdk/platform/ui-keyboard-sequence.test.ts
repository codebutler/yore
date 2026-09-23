import { expect, test } from "bun:test";
import type { KeyInput, KeySequenceCancellationReason, KeySequenceRoute } from "./keyboard.ts";
import { UiKeyboard } from "./ui-keyboard.ts";

function key(
  kind: "down" | "up",
  code = "KeyA",
  options: {
    readonly repeat?: boolean;
    readonly key?: string;
    readonly keyCode?: number;
    readonly location?: number;
  } = {},
): KeyInput {
  return {
    kind,
    key: options.key ?? code,
    code,
    keyCode: options.keyCode ?? 0,
    location: options.location ?? 0,
    repeat: options.repeat ?? false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  };
}

const repeat = (code = "KeyA", options: Parameters<typeof key>[2] = {}): KeyInput =>
  key("down", code, { ...options, repeat: true });

const route = (
  deliver: KeySequenceRoute["deliver"],
  cancel: KeySequenceRoute["cancel"] = () => {},
): KeySequenceRoute => ({ deliver, cancel });

test("legacy registrations retain exact per-event routing without claiming held-state cleanup", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  const removeOld = keyboard.push("old", (event) => void calls.push(`old:${event.kind}`));
  keyboard.dispatch(key("down"));
  removeOld();
  keyboard.push("new", (event) => void calls.push(`new:${event.kind}`));

  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));
  expect(calls).toEqual(["old:down"]);

  keyboard.dispatch(key("down"));
  keyboard.dispatch(key("up"));
  expect(calls).toEqual(["old:down", "new:down", "new:up"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("route unregistration cancels the exact held sequence before a replacement registration", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  const cancellations: KeySequenceCancellationReason[] = [];
  const removeOld = keyboard.pushRoute("old", () =>
    route(
      (event) => void calls.push(`old:${event.kind}`),
      (reason) => cancellations.push(reason),
    ),
  );
  keyboard.dispatch(key("down"));
  removeOld();
  keyboard.pushRoute("new", () => route((event) => void calls.push(`new:${event.kind}`)));

  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));
  expect(calls).toEqual(["old:down"]);
  expect(cancellations).toEqual(["registration-disposed"]);
  keyboard.dispatch(key("down"));
  keyboard.dispatch(key("up"));
  expect(calls).toEqual(["old:down", "new:down", "new:up"]);
});

test("initial tier order becomes the immutable repeat and terminal chain", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  keyboard.push("global", () => void calls.push("global"), { tier: "global" });
  keyboard.push(
    "semantic-stop",
    (event) => {
      calls.push("semantic");
      event.stopPropagation?.();
    },
    { tier: "semantic" },
  );
  keyboard.push("transient-prevent", (event) => {
    calls.push("transient");
    event.preventDefault();
  });

  expect(keyboard.dispatch(key("down"))).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  keyboard.push("late", () => void calls.push("late"));
  expect(keyboard.dispatch(repeat())).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(keyboard.dispatch(key("up"))).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(calls).toEqual([
    "transient",
    "semantic",
    "transient",
    "semantic",
    "transient",
    "semantic",
  ]);
});

test("same code at different locations and empty-code fallbacks are distinct", () => {
  const keyboard = new UiKeyboard();
  const identities: string[] = [];
  keyboard.pushRoute("owner", (identity) => {
    identities.push(`${identity.code}:${identity.key}:${identity.keyCode}:${identity.location}`);
    return route(() => {});
  });

  keyboard.dispatch(key("down", "ShiftLeft", { key: "Shift", location: 1 }));
  keyboard.dispatch(key("down", "ShiftLeft", { key: "Shift", location: 2 }));
  keyboard.dispatch(key("down", "", { key: "Unidentified", keyCode: 1, location: 0 }));
  keyboard.dispatch(key("down", "", { key: "Unidentified", keyCode: 2, location: 0 }));
  expect(keyboard.activeSequenceCount).toBe(4);
  expect(identities).toEqual([
    "ShiftLeft:Shift:0:1",
    "ShiftLeft:Shift:0:2",
    ":Unidentified:1:0",
    ":Unidentified:2:0",
  ]);

  keyboard.dispatch(key("up", "ShiftLeft", { key: "Shift", location: 1 }));
  keyboard.dispatch(key("up", "ShiftLeft", { key: "Shift", location: 2 }));
  keyboard.dispatch(key("up", "", { key: "Unidentified", keyCode: 1 }));
  keyboard.dispatch(key("up", "", { key: "Unidentified", keyCode: 2 }));
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("orphan repeats and key-ups never resolve current registrations", () => {
  const keyboard = new UiKeyboard();
  let calls = 0;
  keyboard.push("handler", () => void calls++);
  expect(keyboard.dispatch(repeat("KeyQ"))).toEqual({
    nativeDefault: "allow",
    propagation: "continue",
  });
  expect(keyboard.dispatch(key("up", "KeyQ"))).toEqual({
    nativeDefault: "allow",
    propagation: "continue",
  });
  expect(calls).toBe(0);
});

test("factory cancellation, unregistration, and disposal retire returned orphan routes once", () => {
  for (const action of ["cancel", "unregister", "dispose"] as const) {
    const keyboard = new UiKeyboard();
    const cancellations: KeySequenceCancellationReason[] = [];
    let deliveries = 0;
    let unregister = () => {};
    unregister = keyboard.pushRoute("owner", () => {
      if (action === "cancel") keyboard.cancelSequences();
      if (action === "unregister") unregister();
      if (action === "dispose") keyboard.dispose();
      return route(
        () => void deliveries++,
        (reason) => cancellations.push(reason),
      );
    });

    keyboard.dispatch(key("down"));
    expect(deliveries).toBe(0);
    expect(cancellations).toEqual([
      action === "cancel"
        ? "host-cancelled"
        : action === "unregister"
          ? "registration-disposed"
          : "keyboard-disposed",
    ]);
    expect(keyboard.activeSequenceCount).toBe(0);
  }
});

test("a factory-created replacement owns the code before the old orphan returns", () => {
  const keyboard = new UiKeyboard();
  const cancellations: KeySequenceCancellationReason[] = [];
  const deliveries: string[] = [];
  let nested = false;
  keyboard.pushRoute("owner", () => {
    const label = nested ? "new" : "old";
    if (!nested) {
      nested = true;
      keyboard.dispatch(key("down"));
    }
    return route(
      (event) => void deliveries.push(`${label}:${event.kind}:${event.repeat}`),
      (reason) => cancellations.push(reason),
    );
  });

  keyboard.dispatch(key("down"));
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));
  expect(deliveries).toEqual(["new:down:false", "new:down:true", "new:up:false"]);
  expect(cancellations).toEqual(["replaced"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("an attached route keeps its terminal lease through a nested repeat and key-up", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  keyboard.pushRoute("owner", () =>
    route((event) => {
      calls.push(`${event.kind}:${event.repeat}`);
      if (event.kind === "down" && !event.repeat) {
        keyboard.dispatch(repeat());
        keyboard.dispatch(key("up"));
      }
    }),
  );

  keyboard.dispatch(key("down"));
  expect(calls).toEqual(["down:false", "down:true", "up:false"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("factory throws after unwinding its own allocation and broker cleans prior routes", () => {
  const keyboard = new UiKeyboard();
  const failure = new Error("factory failed");
  const cancellations: KeySequenceCancellationReason[] = [];
  let factoryAllocation = 0;
  keyboard.pushRoute("throwing factory", () => {
    factoryAllocation += 1;
    factoryAllocation -= 1;
    throw failure;
  });
  keyboard.pushRoute("already acquired", () =>
    route(
      () => {},
      (reason) => cancellations.push(reason),
    ),
  );

  expect(() => keyboard.dispatch(key("down"))).toThrow(failure);
  expect(factoryAllocation).toBe(0);
  expect(cancellations).toEqual(["delivery-failed"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("old terminal failure cancels its exact route without clearing a nested same-code owner", () => {
  const keyboard = new UiKeyboard();
  const failure = new Error("old terminal failed");
  const cancellations: Array<{ readonly token: number; readonly reason: string }> = [];
  let nextToken = 0;
  let heldToken: number | undefined;
  keyboard.pushRoute("owner", () => {
    const token = ++nextToken;
    return route(
      (event) => {
        if (event.kind === "down" && !event.repeat) heldToken = token;
        if (event.kind === "up" && token === 1) {
          keyboard.dispatch(key("down"));
          throw failure;
        }
        if (event.kind === "up" && heldToken === token) heldToken = undefined;
      },
      (reason) => {
        cancellations.push({ token, reason });
        if (heldToken === token) heldToken = undefined;
      },
    );
  });

  keyboard.dispatch(key("down"));
  expect(() => keyboard.dispatch(key("up"))).toThrow(failure);
  expect(heldToken).toBe(2);
  expect(cancellations).toEqual([{ token: 1, reason: "delivery-failed" }]);
  expect(keyboard.activeSequenceCount).toBe(1);
  keyboard.dispatch(key("up"));
  expect(heldToken).toBeUndefined();
});

test("bulk cancellation detaches every selected sequence before callbacks", () => {
  const keyboard = new UiKeyboard();
  const deliveries: string[] = [];
  const cancellations: string[] = [];
  keyboard.pushRoute("owner", (identity) =>
    route(
      (event) => void deliveries.push(`${identity.code}:${event.kind}:${event.repeat}`),
      () => {
        cancellations.push(identity.code);
        if (identity.code === "KeyA") {
          keyboard.dispatch(repeat("KeyB"));
          keyboard.dispatch(key("up", "KeyB"));
        }
      },
    ),
  );
  keyboard.dispatch(key("down", "KeyA"));
  keyboard.dispatch(key("down", "KeyB"));
  keyboard.cancelSequences();

  expect(deliveries).toEqual(["KeyA:down:false", "KeyB:down:false"]);
  expect(cancellations).toEqual(["KeyA", "KeyB"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("cancellation attempts all old owners and preserves callback-created replacements", () => {
  const keyboard = new UiKeyboard();
  const cleanupA = new Error("cleanup A");
  const cleanupB = new Error("cleanup B");
  const cancelled: string[] = [];
  let replacementCreated = false;
  keyboard.pushRoute("owner", (identity) =>
    route(
      () => {},
      () => {
        cancelled.push(identity.code);
        if (identity.code === "KeyA" && !replacementCreated) {
          replacementCreated = true;
          keyboard.dispatch(key("down", "KeyA"));
          throw cleanupA;
        }
        if (identity.code === "KeyB") throw cleanupB;
      },
    ),
  );
  keyboard.dispatch(key("down", "KeyA"));
  keyboard.dispatch(key("down", "KeyB"));

  let failure: unknown;
  try {
    keyboard.cancelSequences();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors).toEqual([cleanupA, cleanupB]);
  expect(cancelled).toEqual(["KeyA", "KeyB"]);
  expect(keyboard.activeSequenceCount).toBe(1);
  keyboard.dispatch(key("up", "KeyA"));
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("terminal stop completes its owner and exactly cancels unvisited held routes", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  const cancellations: string[] = [];
  keyboard.pushRoute("lower", () =>
    route(
      (event) => void calls.push(`lower:${event.kind}`),
      (reason) => cancellations.push(`lower:${reason}`),
    ),
  );
  keyboard.pushRoute("upper", () =>
    route(
      (event) => {
        calls.push(`upper:${event.kind}`);
        return event.kind === "up";
      },
      (reason) => cancellations.push(`upper:${reason}`),
    ),
  );

  keyboard.dispatch(key("down"));
  keyboard.dispatch(key("up"));
  expect(calls).toEqual(["upper:down", "lower:down", "upper:up"]);
  expect(cancellations).toEqual(["lower:terminal-blocked"]);
});

test("completed terminal owners are not cancelled when a later route throws", () => {
  const keyboard = new UiKeyboard();
  const failure = new Error("lower up failed");
  const cleanupFailure = new Error("lower cleanup failed");
  const cancellations: string[] = [];
  keyboard.pushRoute("lower", () =>
    route(
      (event) => {
        if (event.kind === "up") throw failure;
      },
      (reason) => {
        cancellations.push(`lower:${reason}`);
        throw cleanupFailure;
      },
    ),
  );
  keyboard.pushRoute("upper", () =>
    route(
      () => {},
      (reason) => cancellations.push(`upper:${reason}`),
    ),
  );

  keyboard.dispatch(key("down"));
  let thrown: unknown;
  try {
    keyboard.dispatch(key("up"));
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AggregateError);
  expect((thrown as AggregateError).errors).toEqual([failure, cleanupFailure]);
  expect(cancellations).toEqual(["lower:delivery-failed"]);
  keyboard.cancelSequences();
  expect(cancellations).toEqual(["lower:delivery-failed"]);
});

test("registration disposal snapshots all affected routes before cleanup callbacks", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let remove = () => {};
  remove = keyboard.pushRoute("owner", (identity) =>
    route(
      (event) => void calls.push(`${identity.code}:${event.kind}`),
      () => {
        if (identity.code === "KeyA") {
          keyboard.dispatch(repeat("KeyB"));
          keyboard.dispatch(key("up", "KeyB"));
        }
      },
    ),
  );
  keyboard.dispatch(key("down", "KeyA"));
  keyboard.dispatch(key("down", "KeyB"));
  remove();
  expect(calls).toEqual(["KeyA:down", "KeyB:down"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("disposal during delivery cancels the attached exact owner and stops the chain", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  keyboard.pushRoute("lower", () => route(() => void calls.push("lower")));
  keyboard.pushRoute("owner", () =>
    route(
      () => {
        calls.push("owner");
        keyboard.dispose();
      },
      (reason) => calls.push(`cancel:${reason}`),
    ),
  );

  keyboard.dispatch(key("down"));
  expect(calls).toEqual(["owner", "cancel:keyboard-disposed"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("identity and delivered samples are immutable and completed routes stay bounded", () => {
  const keyboard = new UiKeyboard();
  const frozen: boolean[] = [];
  keyboard.pushRoute("owner", (identity) => {
    frozen.push(Object.isFrozen(identity));
    return route((event) => void frozen.push(Object.isFrozen(event)));
  });

  for (let index = 0; index < 100; index += 1) {
    keyboard.dispatch(key("down", `Key${index}`));
    keyboard.dispatch(key("up", `Key${index}`));
  }
  expect(frozen.every(Boolean)).toBe(true);
  expect(keyboard.activeSequenceCount).toBe(0);
  keyboard.cancelSequences();
});
