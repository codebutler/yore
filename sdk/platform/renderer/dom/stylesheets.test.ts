import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  adoptStyleSheetResources,
  createStyleSheetResource,
  registerStyleRule,
  registeredStyleRules,
  resetStyleSheetStateForTest,
  setStyleResourceHost,
  setStyleRuleSink,
} from "./stylesheets.ts";

beforeEach(() => resetStyleSheetStateForTest());
afterEach(() => resetStyleSheetStateForTest());

test("stylesheet rules are deduplicated and replayed when a sink is installed", () => {
  const resource = createStyleSheetResource(`test-rules-${Date.now()}`);
  const inserted: string[] = [];

  registerStyleRule(resource, ".first { color: red; }");
  registerStyleRule(resource, ".first { color: red; }");
  setStyleRuleSink({ insert: (_resource, rule) => inserted.push(rule) });

  expect(registeredStyleRules(resource)).toEqual([".first { color: red; }"]);
  expect(inserted).toEqual([".first { color: red; }"]);

  setStyleRuleSink({ insert: () => {} });
});

test("stylesheet resources adopted before a host is installed are delivered once", () => {
  const resource = createStyleSheetResource(`test-resource-${Date.now()}`);
  const adopted: readonly object[][] = [];

  adoptStyleSheetResources([resource]);
  setStyleResourceHost({ adopt: (resources) => adopted.push(resources) });

  expect(adopted).toHaveLength(1);
  expect(adopted[0]).toEqual([resource]);

  setStyleResourceHost({ adopt: () => {} });
});
