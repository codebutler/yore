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

test("remote sequence cancellation leaves the same locally held physical key live", () => {
  const keyboard = new UiKeyboard();
  const delivered: string[] = [];
  const cancelled: string[] = [];
  let source = "local";
  keyboard.pushRoute("tracked", () => {
    const owner = source;
    return route(
      (event) => void delivered.push(`${owner}:${event.kind}`),
      () => void cancelled.push(owner),
    );
  });
  keyboard.dispatch(key("down"));
  source = "remote";
  keyboard.dispatch(key("down"), undefined, "remote");
  expect(keyboard.activeSequenceCount).toBe(2);
  keyboard.captureCancellation("remote").finish();
  expect(cancelled).toEqual(["remote"]);
  keyboard.dispatch(key("up"));
  keyboard.dispatch(key("up"), undefined, "remote");
  expect(delivered).toEqual(["local:down", "remote:down", "local:up"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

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
    identities.push(
      `${identity.code}:${identity.key}:${String(identity.keyCode)}:${String(identity.location)}`,
    );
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

test("a key that closed what took it does nothing more while it is held down", () => {
  const nothing = { nativeDefault: "suppress", propagation: "stop" } as const;
  // Alone, and with something that hears every key.
  for (const hears of [false, true]) {
    const keyboard = new UiKeyboard();
    const calls: string[] = [];
    if (hears) keyboard.push("listener", (event) => void calls.push(event.kind), { tier: "first" });
    keyboard.push("text", () => void calls.push("text"), { tier: "semantic" });
    const close = keyboard.push(
      "menu",
      (event) => {
        event.consume();
        close();
      },
      { keys: "all" },
    );
    let consumed = 0;
    const held = { ...repeat("Enter"), consume: () => void consumed++ };
    expect(keyboard.dispatch(key("down", "Enter"))).toEqual(nothing);
    expect(keyboard.dispatch(held)).toEqual(nothing);
    expect(keyboard.dispatch(held)).toEqual(nothing);
    expect(consumed).toBe(2);
    expect(calls).toEqual(hears ? ["down", "down", "down"] : []);
    keyboard.dispatch(key("up", "Enter"));
    // The next press is the text's again.
    keyboard.dispatch(key("down", "Enter"));
    expect(calls.at(-1)).toBe("text");
  }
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
      (event) => void deliveries.push(`${identity.code}:${event.kind}:${String(event.repeat)}`),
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
    route((event) => void calls.push(`lower:${event.kind}:${String(event.repeat)}`)),
  );
  keyboard.pushRoute("upper", (_identity, lease) =>
    route(
      (event) => {
        calls.push(`upper:${event.kind}:${String(event.repeat)}`);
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
    route((event) => void calls.push(`lower:${event.kind}:${String(event.repeat)}`)),
  );
  const removeUpper = keyboard.pushRoute("upper", (_identity, lease) => {
    upperLease = lease;
    return route(
      (event) => void calls.push(`upper:${event.kind}:${String(event.repeat)}`),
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
      (event) => void calls.push(`${String(currentToken)}:${event.kind}:${String(event.repeat)}`),
      (reason) => {
        calls.push(`${String(currentToken)}:cancel:${reason}`);
        if (currentToken === 1) {
          keyboard.dispatch(key("down"));
          throw failure;
        }
      },
    );
  });

  keyboard.dispatch(key("down"));
  expect(() => {
    leases[0].retire();
  }).toThrow(failure);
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
      (event) => void deliveries.push(`${label}:${event.kind}:${String(event.repeat)}`),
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
      calls.push(`${event.kind}:${String(event.repeat)}`);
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
      (event) => void deliveries.push(`${identity.code}:${event.kind}:${String(event.repeat)}`),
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
    keyboard.dispatch(key("down", `Key${String(index)}`));
    keyboard.dispatch(key("up", `Key${String(index)}`));
  }
  expect(frozen.every(Boolean)).toBe(true);
  expect(keyboard.activeSequenceCount).toBe(0);
  keyboard.cancelSequences();
});

test("explicit lanes capture complete local tiers before desktop with monotonic suppression", () => {
  const keyboard = new UiKeyboard();
  const local = keyboard.createLane("local");
  const desktop = keyboard.createLane("desktop");
  const calls: string[] = [];
  const register = (
    lane: typeof local,
    name: string,
    tier: "transient" | "semantic" | "global",
    action: (event: KeyInput) => void = () => {},
  ) =>
    lane.registrations.push(
      name,
      (event) => {
        calls.push(`${name}:${event.kind}:${String(event.repeat)}`);
        action(event);
      },
      { tier },
    );
  register(local, "local-global", "global");
  register(local, "local-semantic", "semantic");
  register(local, "local-transient", "transient", (event) => {
    event.preventDefault();
  });
  register(desktop, "desktop-global", "global");
  register(desktop, "desktop-semantic", "semantic", (event) => event.stopPropagation?.());
  register(desktop, "desktop-transient", "transient");

  expect(keyboard.dispatch(key("down"), { lanes: [local, desktop] })).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(keyboard.dispatch(repeat())).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(keyboard.dispatch(key("up"))).toEqual({
    nativeDefault: "suppress",
    propagation: "stop",
  });
  expect(calls).toEqual(
    Array.from({ length: 3 }, (_, index) => {
      const phase = index === 0 ? "down:false" : index === 1 ? "down:true" : "up:false";
      return [
        `local-transient:${phase}`,
        `local-semantic:${phase}`,
        `local-global:${phase}`,
        `desktop-transient:${phase}`,
        `desktop-semantic:${phase}`,
      ];
    }).flat(),
  );
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("explicit plans reject empty foreign retired and duplicate lanes before sequence effects", () => {
  const keyboard = new UiKeyboard();
  const other = new UiKeyboard();
  const local = keyboard.createLane("local");
  const foreign = other.createLane("foreign");
  let factories = 0;
  local.registrations.pushRoute("owner", () => {
    factories++;
    return route(() => {});
  });

  expect(() => keyboard.dispatch(key("down"), { lanes: [] })).toThrow("cannot be empty");
  expect(() => keyboard.dispatch(key("down"), { lanes: [foreign] })).toThrow(
    "belongs to another keyboard",
  );
  expect(() => keyboard.dispatch(key("down"), { lanes: [local, local] })).toThrow("duplicate lane");
  expect(factories).toBe(0);
  expect(keyboard.activeSequenceCount).toBe(0);

  local.retire();
  expect(() => keyboard.dispatch(key("down"), { lanes: [local] })).toThrow("lane is retired");
  expect(factories).toBe(0);
  expect(keyboard.activeSequenceCount).toBe(0);
  other.dispose();
  keyboard.dispose();
});

test("selection misuse on repeat or up leaves the existing sequence untouched", () => {
  const keyboard = new UiKeyboard();
  const lane = keyboard.createLane("owner");
  const calls: string[] = [];
  lane.registrations.pushRoute("owner", () =>
    route((event) => void calls.push(`${event.kind}:${String(event.repeat)}`)),
  );
  keyboard.dispatch(key("down"), { lanes: [lane] });

  expect(() => keyboard.dispatch(repeat(), { lanes: [lane] })).toThrow(
    "only valid for a non-repeat key down",
  );
  expect(() => keyboard.dispatch(key("up"), { lanes: [lane] })).toThrow(
    "only valid for a non-repeat key down",
  );
  expect(keyboard.activeSequenceCount).toBe(1);
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));
  expect(calls).toEqual(["down:false", "down:true", "up:false"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("lane retirement cancels only local records and stale disposers cannot affect peers", () => {
  const keyboard = new UiKeyboard();
  const local = keyboard.createLane("local");
  const desktop = keyboard.createLane("desktop");
  const calls: string[] = [];
  const removeLocal = local.registrations.pushRoute("local", () =>
    route(
      (event) => void calls.push(`local:${event.kind}:${String(event.repeat)}`),
      (reason) => calls.push(`local:cancel:${reason}`),
    ),
  );
  desktop.registrations.pushRoute("desktop", () =>
    route(
      (event) => void calls.push(`desktop:${event.kind}:${String(event.repeat)}`),
      (reason) => calls.push(`desktop:cancel:${reason}`),
    ),
  );

  keyboard.dispatch(key("down"), { lanes: [local, desktop] });
  local.retire();
  removeLocal();
  local.retire();
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual([
    "local:down:false",
    "desktop:down:false",
    "local:cancel:registration-disposed",
    "desktop:down:true",
    "desktop:up:false",
  ]);
  expect(local.current()).toBe(false);
  expect(desktop.current()).toBe(true);
  expect(() => local.registrations.push("late", () => {})).toThrow("lane is retired");
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("registration disposal preserves captured peer records and removes an empty sequence", () => {
  const keyboard = new UiKeyboard();
  const lane = keyboard.createLane("shared");
  const calls: string[] = [];
  lane.registrations.pushRoute("peer", () =>
    route((event) => void calls.push(`peer:${event.kind}:${String(event.repeat)}`)),
  );
  const removeOwner = lane.registrations.pushRoute("owner", () =>
    route(
      (event) => void calls.push(`owner:${event.kind}:${String(event.repeat)}`),
      (reason) => calls.push(`owner:cancel:${reason}`),
    ),
  );
  keyboard.dispatch(key("down"), { lanes: [lane] });
  removeOwner();
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));
  expect(calls).toEqual([
    "owner:down:false",
    "peer:down:false",
    "owner:cancel:registration-disposed",
    "peer:down:true",
    "peer:up:false",
  ]);

  const empty = keyboard.createLane("empty");
  keyboard.dispatch(key("down", "KeyE"), { lanes: [empty] });
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("factory and initial-down lane retirement cancel the orphan and stop lower discovery", () => {
  for (const phase of ["factory", "down"] as const) {
    const keyboard = new UiKeyboard();
    const local = keyboard.createLane(`local-${phase}`);
    const desktop = keyboard.createLane(`desktop-${phase}`);
    const calls: string[] = [];
    local.registrations.pushRoute("lower-local", () => {
      calls.push("lower-local:factory");
      return route(() => calls.push("lower-local:deliver"));
    });
    local.registrations.pushRoute("retiring-local", () => {
      if (phase === "factory") local.retire();
      return route(
        () => {
          calls.push("owner:down");
          if (phase === "down") local.retire();
        },
        (reason) => calls.push(`owner:cancel:${reason}`),
      );
    });
    desktop.registrations.pushRoute("desktop", () => {
      calls.push("desktop:factory");
      return route(() => calls.push("desktop:deliver"));
    });

    keyboard.dispatch(key("down"), { lanes: [local, desktop] });
    expect(calls).toEqual(
      phase === "factory"
        ? ["owner:cancel:registration-disposed"]
        : ["owner:down", "owner:cancel:registration-disposed"],
    );
    expect(keyboard.activeSequenceCount).toBe(0);
  }
});

test("registration disposal in factory down repeat and up preserves only already captured peers", () => {
  for (const phase of ["factory", "down", "repeat", "up"] as const) {
    const keyboard = new UiKeyboard();
    const lane = keyboard.createLane(`registration-${phase}`);
    const calls: string[] = [];
    lane.registrations.pushRoute("peer", () => {
      calls.push("peer:factory");
      return route((event) => void calls.push(`peer:${event.kind}:${String(event.repeat)}`));
    });
    let remove = () => {};
    remove = lane.registrations.pushRoute("owner", () => {
      if (phase === "factory") remove();
      return route(
        (event) => {
          calls.push(`owner:${event.kind}:${String(event.repeat)}`);
          if (
            (phase === "down" && event.kind === "down" && !event.repeat) ||
            (phase === "repeat" && event.repeat) ||
            (phase === "up" && event.kind === "up")
          )
            remove();
        },
        (reason) => calls.push(`owner:cancel:${reason}`),
      );
    });

    keyboard.dispatch(key("down"), { lanes: [lane] });
    if (phase === "repeat") keyboard.dispatch(repeat());
    if (phase === "up" || phase === "repeat") keyboard.dispatch(key("up"));

    expect(calls).toEqual(
      phase === "factory"
        ? ["owner:cancel:registration-disposed"]
        : phase === "down"
          ? ["owner:down:false", "owner:cancel:registration-disposed"]
          : phase === "repeat"
            ? [
                "owner:down:false",
                "peer:factory",
                "peer:down:false",
                "owner:down:true",
                "owner:cancel:registration-disposed",
                "peer:down:true",
                "peer:up:false",
              ]
            : [
                "owner:down:false",
                "peer:factory",
                "peer:down:false",
                "owner:up:false",
                "owner:cancel:registration-disposed",
                "peer:up:false",
              ],
    );
    expect(keyboard.activeSequenceCount).toBe(0);
  }
});

test("repeat and terminal lane retirement preserve already captured desktop ownership", () => {
  for (const phase of ["repeat", "up"] as const) {
    const keyboard = new UiKeyboard();
    const local = keyboard.createLane(`local-${phase}`);
    const desktop = keyboard.createLane(`desktop-${phase}`);
    const calls: string[] = [];
    local.registrations.pushRoute("local", () =>
      route(
        (event) => {
          calls.push(`local:${event.kind}:${String(event.repeat)}`);
          if ((phase === "repeat" && event.repeat) || (phase === "up" && event.kind === "up"))
            local.retire();
        },
        (reason) => calls.push(`local:cancel:${reason}`),
      ),
    );
    desktop.registrations.pushRoute("desktop", () =>
      route((event) => void calls.push(`desktop:${event.kind}:${String(event.repeat)}`)),
    );
    keyboard.dispatch(key("down"), { lanes: [local, desktop] });
    if (phase === "repeat") keyboard.dispatch(repeat());
    keyboard.dispatch(key("up"));

    expect(calls).toEqual(
      phase === "repeat"
        ? [
            "local:down:false",
            "desktop:down:false",
            "local:down:true",
            "local:cancel:registration-disposed",
            "desktop:down:true",
            "desktop:up:false",
          ]
        : [
            "local:down:false",
            "desktop:down:false",
            "local:up:false",
            "local:cancel:registration-disposed",
            "desktop:up:false",
          ],
    );
    expect(keyboard.activeSequenceCount).toBe(0);
  }
});

test("registration retirement detaches all old records before callbacks and preserves peer delivery", () => {
  const keyboard = new UiKeyboard();
  const lane = keyboard.createLane("retired-registration");
  const peer = keyboard.createLane("peer");
  const calls: string[] = [];
  let remove = () => {};
  remove = lane.registrations.pushRoute("owner", (identity) =>
    route(
      (event) => void calls.push(`owner:${identity.code}:${event.kind}:${String(event.repeat)}`),
      () => {
        calls.push(`cancel:${identity.code}`);
        if (identity.code === "KeyA") {
          keyboard.dispatch(repeat("KeyB"));
          keyboard.dispatch(key("up", "KeyB"));
        }
      },
    ),
  );
  peer.registrations.pushRoute("peer", (identity) =>
    route(
      (event) => void calls.push(`peer:${identity.code}:${event.kind}:${String(event.repeat)}`),
    ),
  );
  keyboard.dispatch(key("down", "KeyA"), { lanes: [lane, peer] });
  keyboard.dispatch(key("down", "KeyB"), { lanes: [lane, peer] });
  remove();

  expect(calls).toEqual([
    "owner:KeyA:down:false",
    "peer:KeyA:down:false",
    "owner:KeyB:down:false",
    "peer:KeyB:down:false",
    "cancel:KeyA",
    "peer:KeyB:down:true",
    "peer:KeyB:up:false",
    "cancel:KeyB",
  ]);
  keyboard.dispatch(key("up", "KeyA"));
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("lane retirement detaches every sequence before callbacks and keeps peer lanes routable", () => {
  const keyboard = new UiKeyboard();
  const local = keyboard.createLane("local");
  const desktop = keyboard.createLane("desktop");
  const calls: string[] = [];
  local.registrations.pushRoute("local", (identity) =>
    route(
      (event) => void calls.push(`local:${identity.code}:${event.kind}:${String(event.repeat)}`),
      () => {
        calls.push(`cancel:${identity.code}`);
        if (identity.code === "KeyA") {
          keyboard.dispatch(repeat("KeyB"));
          keyboard.dispatch(key("up", "KeyB"));
        }
      },
    ),
  );
  desktop.registrations.pushRoute("desktop", (identity) =>
    route(
      (event) => void calls.push(`desktop:${identity.code}:${event.kind}:${String(event.repeat)}`),
    ),
  );
  keyboard.dispatch(key("down", "KeyA"), { lanes: [local, desktop] });
  keyboard.dispatch(key("down", "KeyB"), { lanes: [local, desktop] });
  local.retire();

  expect(calls).toEqual([
    "local:KeyA:down:false",
    "desktop:KeyA:down:false",
    "local:KeyB:down:false",
    "desktop:KeyB:down:false",
    "cancel:KeyA",
    "desktop:KeyB:down:true",
    "desktop:KeyB:up:false",
    "cancel:KeyB",
  ]);
  keyboard.dispatch(key("up", "KeyA"));
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("throwing lane cancellation preserves a callback-created replacement in another lane", () => {
  const keyboard = new UiKeyboard();
  const local = keyboard.createLane("local");
  const desktop = keyboard.createLane("desktop");
  const failure = new Error("local cleanup failed");
  const calls: string[] = [];
  local.registrations.pushRoute("local", () =>
    route(
      (event) => void calls.push(`local:${event.kind}`),
      () => {
        calls.push("local:cancel");
        keyboard.dispatch(key("down"), { lanes: [desktop] });
        throw failure;
      },
    ),
  );
  desktop.registrations.pushRoute("desktop", () =>
    route((event) => void calls.push(`desktop:${event.kind}:${String(event.repeat)}`)),
  );
  keyboard.dispatch(key("down"), { lanes: [local, desktop] });

  let thrown: unknown;
  try {
    local.retire();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AggregateError);
  expect((thrown as AggregateError).errors).toEqual([failure]);
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));
  expect(calls).toEqual([
    "local:down",
    "desktop:down:false",
    "local:cancel",
    "desktop:down:false",
    "desktop:down:true",
    "desktop:up:false",
  ]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("provisional lane retirement and nested terminal delivery clean one orphan without leaks", () => {
  const keyboard = new UiKeyboard();
  const lane = keyboard.createLane("provisional");
  const calls: string[] = [];
  lane.registrations.pushRoute("owner", () => {
    lane.retire();
    keyboard.dispatch(key("up"));
    return route(
      () => calls.push("delivered"),
      (reason) => calls.push(`cancel:${reason}`),
    );
  });

  keyboard.dispatch(key("down"), { lanes: [lane] });
  expect(calls).toEqual(["cancel:registration-disposed"]);
  expect(keyboard.activeSequenceCount).toBe(0);
  keyboard.cancelSequences();
});

test("separate keyboards keep lane locations registration and teardown isolated", () => {
  const first = new UiKeyboard();
  const second = new UiKeyboard();
  const firstLane = first.createLane("first");
  const secondLane = second.createLane("second");
  const calls: string[] = [];
  firstLane.registrations.pushRoute("first", (identity) =>
    route((event) => void calls.push(`first:${String(identity.location)}:${event.kind}`)),
  );
  secondLane.registrations.pushRoute("second", (identity) =>
    route((event) => void calls.push(`second:${String(identity.location)}:${event.kind}`)),
  );
  first.dispatch(key("down", "ShiftLeft", { key: "Shift", location: 1 }), {
    lanes: [firstLane],
  });
  second.dispatch(key("down", "ShiftLeft", { key: "Shift", location: 2 }), {
    lanes: [secondLane],
  });
  first.dispose();
  second.dispatch(key("up", "ShiftLeft", { key: "Shift", location: 2 }));

  expect(calls).toEqual(["first:1:down", "second:2:down", "second:2:up"]);
  expect(firstLane.current()).toBe(false);
  expect(secondLane.current()).toBe(true);
  expect(second.activeSequenceCount).toBe(0);
  second.dispose();
});

test("captured cancellation is callback-free until one exact finish and preserves replacements", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let generation = 0;
  keyboard.pushRoute("owner", () => {
    const current = ++generation;
    return route(
      (event) => void calls.push(`${String(current)}:${event.kind}:${String(event.repeat)}`),
      (reason) => calls.push(`${String(current)}:cancel:${reason}`),
    );
  });

  keyboard.dispatch(key("down"));
  const cancellation = keyboard.captureCancellation();
  expect(keyboard.activeSequenceCount).toBe(0);
  expect(calls).toEqual(["1:down:false"]);

  keyboard.dispatch(key("down"));
  cancellation.finish();
  cancellation.finish();
  keyboard.dispatch(repeat());
  keyboard.dispatch(key("up"));

  expect(calls).toEqual([
    "1:down:false",
    "2:down:false",
    "1:cancel:host-cancelled",
    "2:down:true",
    "2:up:false",
  ]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("unfinished captures are exactly retired by keyboard registration and lane lifetimes", () => {
  for (const owner of ["keyboard", "registration", "lane"] as const) {
    const keyboard = new UiKeyboard();
    const lane = keyboard.createLane(owner);
    const cancellations: KeySequenceCancellationReason[] = [];
    const remove = lane.registrations.pushRoute("owner", () =>
      route(
        () => {},
        (reason) => cancellations.push(reason),
      ),
    );
    keyboard.dispatch(key("down"), { lanes: [lane] });
    const cancellation = keyboard.captureCancellation();

    if (owner === "keyboard") keyboard.dispose();
    else if (owner === "registration") remove();
    else lane.retire();

    expect(cancellations).toEqual(["host-cancelled"]);
    expect(keyboard.activeSequenceCount).toBe(0);
    cancellation.finish();
    cancellation.finish();
    expect(cancellations).toEqual(["host-cancelled"]);
    if (owner !== "keyboard") keyboard.dispose();
  }
});

test("provisional factories attach to their captured receipt before or after finish", () => {
  for (const finishInsideFactory of [false, true]) {
    const keyboard = new UiKeyboard();
    const calls: string[] = [];
    let cancellation!: ReturnType<UiKeyboard["captureCancellation"]>;
    keyboard.pushRoute("owner", () => {
      cancellation = keyboard.captureCancellation();
      calls.push("captured");
      if (finishInsideFactory) cancellation.finish();
      calls.push("returning");
      return route(
        () => calls.push("delivered"),
        (reason) => calls.push(`cancel:${reason}`),
      );
    });

    keyboard.dispatch(key("down"));
    expect(calls).toEqual(
      finishInsideFactory
        ? ["captured", "returning", "cancel:host-cancelled"]
        : ["captured", "returning"],
    );
    cancellation.finish();
    cancellation.finish();
    expect(calls).toEqual(["captured", "returning", "cancel:host-cancelled"]);
    expect(keyboard.activeSequenceCount).toBe(0);
  }
});

test("capturing an in-flight terminal lease defers its exact cancellation", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  let lease!: KeySequenceRouteLease;
  let cancellation!: ReturnType<UiKeyboard["captureCancellation"]>;
  keyboard.pushRoute("owner", (_identity, currentLease) => {
    lease = currentLease;
    return route(
      (event) => {
        calls.push(event.kind);
        if (event.kind === "up") {
          cancellation = keyboard.captureCancellation();
          expect(currentLease.current()).toBe(false);
          expect(calls).toEqual(["down", "up"]);
        }
      },
      (reason) => calls.push(`cancel:${reason}`),
    );
  });

  keyboard.dispatch(key("down"));
  keyboard.dispatch(key("up"));
  expect(lease.current()).toBe(false);
  expect(calls).toEqual(["down", "up"]);
  cancellation.finish();
  cancellation.finish();
  expect(calls).toEqual(["down", "up", "cancel:host-cancelled"]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("nested captures finish independently and keep callback-created sequences", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  keyboard.pushRoute("owner", (identity) =>
    route(
      (event) => void calls.push(`${identity.code}:${event.kind}`),
      () => {
        calls.push(`${identity.code}:cancel`);
        if (identity.code === "KeyB") keyboard.dispatch(key("down", "KeyC"));
      },
    ),
  );
  keyboard.dispatch(key("down", "KeyA"));
  const outer = keyboard.captureCancellation();
  keyboard.dispatch(key("down", "KeyB"));
  const inner = keyboard.captureCancellation();

  inner.finish();
  outer.finish();
  keyboard.dispatch(repeat("KeyC"));
  keyboard.dispatch(key("up", "KeyC"));

  expect(calls).toEqual([
    "KeyA:down",
    "KeyB:down",
    "KeyB:cancel",
    "KeyC:down",
    "KeyA:cancel",
    "KeyC:down",
    "KeyC:up",
  ]);
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("captured cleanup aggregates thrown undefined and preserves callback replacement ownership", () => {
  const keyboard = new UiKeyboard();
  const cleanupFailure = new Error("second cleanup failed");
  const cancellations: string[] = [];
  let replacement = false;
  keyboard.pushRoute("owner", (identity) =>
    route(
      () => {},
      () => {
        cancellations.push(identity.code);
        if (identity.code === "KeyA" && !replacement) {
          replacement = true;
          keyboard.dispatch(key("down", "KeyA"));
          // Retain the original failure value in this propagation/cleanup regression.
          // oxlint-disable-next-line typescript/only-throw-error
          throw undefined;
        }
        if (identity.code === "KeyB") throw cleanupFailure;
      },
    ),
  );
  keyboard.dispatch(key("down", "KeyA"));
  keyboard.dispatch(key("down", "KeyB"));
  const cancellation = keyboard.captureCancellation();

  let failed = false;
  let failure: unknown;
  try {
    cancellation.finish();
  } catch (error) {
    failed = true;
    failure = error;
  }
  expect(failed).toBe(true);
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors).toEqual([undefined, cleanupFailure]);
  expect(cancellations).toEqual(["KeyA", "KeyB"]);
  expect(keyboard.activeSequenceCount).toBe(1);
  cancellation.finish();
  keyboard.dispatch(key("up", "KeyA"));
  expect(keyboard.activeSequenceCount).toBe(0);
});

test("captured cleanup publishes retirement before reentrant owner teardown", () => {
  for (const teardown of ["registration", "lane", "keyboard"] as const) {
    const keyboard = new UiKeyboard();
    const lane = keyboard.createLane(teardown);
    let cancellations = 0;
    let remove = () => {};
    remove = lane.registrations.pushRoute("owner", () =>
      route(
        () => {},
        () => {
          cancellations++;
          if (teardown === "registration") remove();
          else if (teardown === "lane") lane.retire();
          else keyboard.dispose();
        },
      ),
    );
    keyboard.dispatch(key("down"), { lanes: [lane] });
    const cancellation = keyboard.captureCancellation();

    cancellation.finish();
    cancellation.finish();
    expect(cancellations).toBe(1);
    expect(keyboard.activeSequenceCount).toBe(0);
    if (teardown !== "keyboard") keyboard.dispose();
  }
});

test("a first handler hears a key before what is open; an exclusive one leaves only the focused widget", () => {
  const keyboard = new UiKeyboard();
  const calls: string[] = [];
  const hear = (name: string) => () => void calls.push(name);
  const downs = (): string[] => {
    keyboard.dispatch(key("down"));
    const heard = calls.splice(0);
    keyboard.dispatch(key("up"));
    calls.length = 0;
    return heard;
  };
  keyboard.push("desktop", hear("desktop"), { tier: "global" });
  keyboard.push("widget", hear("widget"), { tier: "semantic" });
  const first = keyboard.push("first", hear("first"), { tier: "first" });
  keyboard.push("menu", hear("menu"));
  expect(downs()).toEqual(["first", "menu", "widget", "desktop"]);
  const mode = keyboard.push("mode", hear("mode"), { tier: "first", exclusive: true });
  expect(downs()).toEqual(["mode", "first", "widget"]);
  mode();
  first();
  expect(downs()).toEqual(["menu", "widget", "desktop"]);
  expect(() => keyboard.push("menu", () => undefined, { exclusive: true })).toThrow();
});
