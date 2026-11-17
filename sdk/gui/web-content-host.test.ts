import { expect, test } from "bun:test";
import type { SessionHost } from "./internal/host-services.ts";
import type { WebContentSessionFactory } from "./internal/engine-sessions.ts";
import { registerWebContentHost, webContentFactoryOf } from "./web-content-host.ts";

function host(): SessionHost {
  return { engine: () => null, pdf: () => null };
}

function factory(label: string): WebContentSessionFactory {
  return { label, start: () => Promise.reject(new Error("lookup must not start a session")) };
}

test("web content is available only on the exact registered host", () => {
  const first = host();
  const second = host();
  const unregistered = host();
  const firstFactory = factory("First");
  const secondFactory = factory("Second");
  registerWebContentHost(first, () => firstFactory);
  registerWebContentHost(second, () => secondFactory);
  expect(webContentFactoryOf(first)).toBe(firstFactory);
  expect(webContentFactoryOf(second)).toBe(secondFactory);
  expect(webContentFactoryOf(unregistered)).toBeNull();
  expect(webContentFactoryOf(undefined)).toBeNull();
  expect(webContentFactoryOf(null)).toBeNull();
  expect("webContent" in first).toBe(false);
});

test("web content reads the supplier's current value, including absence", () => {
  const sessions = host();
  let current: WebContentSessionFactory | null = null;
  registerWebContentHost(sessions, () => current);
  expect(webContentFactoryOf(sessions)).toBeNull();
  current = factory("Available later");
  expect(webContentFactoryOf(sessions)).toBe(current);
  current = null;
  expect(webContentFactoryOf(sessions)).toBeNull();
});

test("replacing one host's supplier leaves another host alone", () => {
  const first = host();
  const second = host();
  const original = factory("Original");
  const replacement = factory("Replacement");
  registerWebContentHost(first, () => original);
  registerWebContentHost(second, () => original);
  registerWebContentHost(first, () => replacement);
  expect(webContentFactoryOf(first)).toBe(replacement);
  expect(webContentFactoryOf(second)).toBe(original);
  registerWebContentHost(first, () => null);
  expect(webContentFactoryOf(first)).toBeNull();
  expect(webContentFactoryOf(second)).toBe(original);
});
