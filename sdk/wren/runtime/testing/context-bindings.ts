// TestRun, Fake and FakeNet as the test runner binds them into ONE test VM.
// The generated system/testing and net/testing bindings
// (sdk/wren/generated/{system,net}/testing/host.ts) reach the running test
// through `currentTest()`; these run each of their
// statics inside the context this VM's test is in now (`runInTest`), so a test
// file's VM sees its own test and no other VM on the page sees any: nothing is
// installed page-wide. Wrapping the generated members (rather than writing them
// out) keeps every TestRun/Fake member covered when the TypeScript gains one.

import type { ServiceBinding } from "../../bindings/define.ts";
import { bindings as SYSTEM_TESTING } from "../../generated/system/testing/host.ts";
import { bindings as NET_TESTING } from "../../generated/net/testing/host.ts";
import { noTest, runInTest, type TestingContext } from "../../../system/testing/internal/host.ts";

type Member = (...args: never[]) => unknown;
type Members = Readonly<Record<string, Member>>;

function scoped(members: Members, current: () => TestingContext | null): Members {
  const out: Record<string, Member> = {};
  for (const [name, fn] of Object.entries(members))
    out[name] = (...args: never[]) => {
      const cx = current();
      if (!cx) throw noTest();
      return runInTest(cx, () => fn(...args));
    };
  return out;
}

/**
 * The system/testing and net/testing statics (TestRun's, Fake's, FakeNet's) for a test VM's
 * `hosts.bindings`: each runs inside `current()`, the context of the test the
 * VM is running now, read at the call (null: NO_TEST).
 */
export function testContextBindings(current: () => TestingContext | null): ServiceBinding[] {
  const out: ServiceBinding[] = [];
  for (const binding of [...SYSTEM_TESTING, ...NET_TESTING]) {
    const impl = binding.impl as { statics?: Members; staticProps?: Members };
    if (!impl.statics && !impl.staticProps) continue;
    out.push({
      desc: binding.desc,
      impl: {
        ...impl,
        ...(impl.statics ? { statics: scoped(impl.statics, current) } : {}),
        ...(impl.staticProps ? { staticProps: scoped(impl.staticProps, current) } : {}),
      },
    } as ServiceBinding);
  }
  return out;
}
