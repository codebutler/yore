import { expect, test } from "bun:test";
import type {
  KeyInput,
  KeySequenceCancellationReason,
  KeySequenceRoute,
  KeySequenceRouteLease,
} from "./keyboard.ts";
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

test("an exact route lease retires once and is inert after retirement or terminal completion", () => {
  const keyboard = new UiKeyboard();
  const leases = new Map<string, KeySequenceRouteLease>();
  const deliveries: string[] = [];
  const cancellations: string[] = [];
  keyboard.pushRoute("owner", (identity, lease) => {
    leases.set(identity.code, lease);
    return route(
      (event) => void deliveries.push(`${identity.code}:${event.kind}:${event.repeat}`),
      (reason) => cancellations.push(`${identity.code}:${reason}`),
    );
  });

  keyboard.dispatch(key("down", "KeyA"));
  expect(leases.get("KeyA")?.current()).toBe(true);
  leases.get("KeyA")?.retire();
  leases.get("KeyA")?.retire();
  expect(leases.get("KeyA")?.current()).toBe(false);
  keyboard.dispatch(repeat("KeyA"));
  keyboard.dispatch(key("up", "KeyA"));

  keyboard.dispatch(key("down", "KeyB"));
  keyboard.dispatch(key("up", "KeyB"));
  expect(leases.get("KeyB")?.current()).toBe(false);
  leases.get("KeyB")?.retire();

  expect(deliveries).toEqual(["KeyA:down:false", "KeyB:down:false", "KeyB:up:false"]);
  expect(cancellations).toEqual(["KeyA:route-invalidated"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("retirement during the initial factory cancels its orphan and never discovers a lower route", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let lowerFactories = 0;
  keyboard.pushRoute("lower", () => {
    lowerFactories += 1;
    return route((event) => void calls.push(`lower:${event.kind}`));
  });
  keyboard.pushRoute("retired factory", (_identity, lease) => {
    expect(lease.current()).toBe(true);
    lease.retire();
    lease.retire();
    expect(lease.current()).toBe(false);
    return route(
      (event) => void calls.push(`retired:${event.kind}`),
      (reason) => calls.push(`retired:cancel:${reason}`),
    );
  });

  keyboard.dispatch(key("down"));
  keyboard.pushRoute("late shortcut", () => route(() => void calls.push("late")));
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual(["retired:cancel:route-invalidated"]);
  expect(lowerFactories).toBe(0);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("retirement during initial delivery closes the chain without shortcut fallthrough", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let lowerFactories = 0;
  keyboard.pushRoute("lower", () => {
    lowerFactories += 1;
    return route(() => void calls.push("lower"));
  });
  keyboard.pushRoute("retiring owner", (_identity, lease) =>
    route(
      (event) => {
        calls.push(`owner:${event.kind}`);
        lease.retire();
      },
      (reason) => calls.push(`owner:cancel:${reason}`),
    ),
  );

  keyboard.dispatch(key("down"));
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual(["owner:down", "owner:cancel:route-invalidated"]);
  expect(lowerFactories).toBe(0);
});

test("repeat retirement preserves only peer routes captured by the original down", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  keyboard.pushRoute("lower", () =>
    route((event) => void calls.push(`lower:${event.kind}:${event.repeat}`)),
  );
  keyboard.pushRoute("upper", (_identity, lease) =>
    route(
      (event) => {
        calls.push(`upper:${event.kind}:${event.repeat}`);
        if (event.repeat) lease.retire();
      },
      (reason) => calls.push(`upper:cancel:${reason}`),
    ),
  );

  keyboard.dispatch(key("down"));
  keyboard.pushRoute("unvisited late", () => route(() => void calls.push("late")));
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual([
    "upper:down:false",
    "lower:down:false",
    "upper:down:true",
    "upper:cancel:route-invalidated",
    "lower:down:true",
    "lower:up:false",
  ]);
});

test("disposing an already retired registration does not cancel its captured peer routes", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let upperLease: KeySequenceRouteLease | undefined;
  keyboard.pushRoute("lower", () =>
    route((event) => void calls.push(`lower:${event.kind}:${event.repeat}`)),
  );
  const removeUpper = keyboard.pushRoute("upper", (_identity, lease) => {
    upperLease = lease;
    return route(
      (event) => void calls.push(`upper:${event.kind}:${event.repeat}`),
      (reason) => calls.push(`upper:cancel:${reason}`),
    );
  });

  keyboard.dispatch(key("down"));
  upperLease?.retire();
  removeUpper();
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual([
    "upper:down:false",
    "lower:down:false",
    "upper:cancel:route-invalidated",
    "lower:down:true",
    "lower:up:false",
  ]);
});

test("terminal retirement is cancellation, not completion, and preserves captured peers", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let upperLease: KeySequenceRouteLease | undefined;
  keyboard.pushRoute("lower", () => route((event) => void calls.push(`lower:${event.kind}`)));
  keyboard.pushRoute("upper", (_identity, lease) => {
    upperLease = lease;
    return route(
      (event) => {
        calls.push(`upper:${event.kind}`);
        if (event.kind === "up") lease.retire();
      },
      (reason) => calls.push(`upper:cancel:${reason}`),
    );
  });

  keyboard.dispatch(key("down"));
  keyboard.dispatch(key("up"));
  upperLease?.retire();

  expect(calls).toEqual([
    "upper:down",
    "lower:down",
    "upper:up",
    "upper:cancel:route-invalidated",
    "lower:up",
  ]);
  expect(upperLease?.current()).toBe(false);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("a provisional orphan cancellation error stays primary while prior routes are cleaned", () => {
  const keyboard = new UiKeyboard();
  const orphanFailure = new Error("orphan cancellation failed");
  const priorCleanupFailure = new Error("prior cleanup failed");
  const cancellations: string[] = [];
  keyboard.pushRoute("invalidating factory", (_identity, lease) => {
    lease.retire();
    return route(
      () => {},
      (reason) => {
        cancellations.push(`orphan:${reason}`);
        throw orphanFailure;
      },
    );
  });
  keyboard.pushRoute("prior route", () =>
    route(
      () => {},
      (reason) => {
        cancellations.push(`prior:${reason}`);
        throw priorCleanupFailure;
      },
    ),
  );

  let thrown: unknown;
  try {
    keyboard.dispatch(key("down"));
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AggregateError);
  expect((thrown as AggregateError).errors).toEqual([orphanFailure, priorCleanupFailure]);
  expect(cancellations).toEqual(["orphan:route-invalidated", "prior:delivery-failed"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("throwing retirement may create a replacement without letting the stale lease affect it", () => {
  const keyboard = new UiKeyboard();
  const failure = new Error("old retirement failed");
  const leases: KeySequenceRouteLease[] = [];
  const calls: string[] = [];
  let token = 0;
  keyboard.pushRoute("owner", (_identity, lease) => {
    const currentToken = ++token;
    leases.push(lease);
    return route(
      (event) => void calls.push(`${currentToken}:${event.kind}:${event.repeat}`),
      (reason) => {
        calls.push(`${currentToken}:cancel:${reason}`);
        if (currentToken === 1) {
          keyboard.dispatch(key("down"));
          throw failure;
        }
      },
    );
  });

  keyboard.dispatch(key("down"));
  expect(() => leases[0].retire()).toThrow(failure);
  expect(leases[0].current()).toBe(false);
  expect(leases[1].current()).toBe(true);
  leases[0].retire();
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual([
    "1:down:false",
    "1:cancel:route-invalidated",
    "2:down:false",
    "2:down:true",
    "2:up:false",
  ]);
  expect(leases[1].current()).toBe(false);
});

test("one route retirement is isolated from another live sequence and bulk cancellation", () => {
  const keyboard = new UiKeyboard();
  const leases = new Map<string, KeySequenceRouteLease>();
  const cancellations: string[] = [];
  keyboard.pushRoute("owner", (identity, lease) => {
    leases.set(identity.code, lease);
    return route(
      () => {},
      (reason) => {
        expect(lease.current()).toBe(false);
        cancellations.push(`${identity.code}:${reason}`);
        if (identity.code === "KeyB") keyboard.dispatch(key("down", "KeyC"));
      },
    );
  });
  keyboard.dispatch(key("down", "KeyA"));
  keyboard.dispatch(key("down", "KeyB"));

  leases.get("KeyA")?.retire();
  expect(leases.get("KeyA")?.current()).toBe(false);
  expect(leases.get("KeyB")?.current()).toBe(true);
  keyboard.cancelSequences();

  expect(cancellations).toEqual(["KeyA:route-invalidated", "KeyB:host-cancelled"]);
  expect(leases.get("KeyA")?.current()).toBe(false);
  expect(leases.get("KeyB")?.current()).toBe(false);
  expect(leases.get("KeyC")?.current()).toBe(true);
  leases.get("KeyA")?.retire();
  leases.get("KeyB")?.retire();
  keyboard.dispatch(key("up", "KeyC"));
  expect(keyboard.activeSequenceCount).toBe(0);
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
