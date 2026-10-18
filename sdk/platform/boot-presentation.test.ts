import { expect, test } from "bun:test";
import {
  bindBootPresentation,
  bindFallbackBootPresentation,
  dismissBootCurtain,
  mountBootCurtain,
  mountEnteringBootCurtain,
  setBootCurtainReadout,
  type BootCurtain,
  type BootPresentation,
} from "./boot-presentation.ts";

function host(name: string, calls: string[]): BootPresentation {
  const curtain = (): BootCurtain => ({ kind: "boot-curtain" });
  return {
    mountBootCurtain() {
      calls.push(`${name}:mount`);
      return curtain();
    },
    mountEnteringBootCurtain() {
      calls.push(`${name}:enter`);
      return curtain();
    },
    dismissBootCurtain() {
      calls.push(`${name}:dismiss`);
    },
    setBootCurtainReadout() {
      calls.push(`${name}:readout`);
    },
  };
}

test("boot presentation needs an explicit host and keeps curtain ownership across overrides", () => {
  const calls: string[] = [];
  expect(() => mountBootCurtain()).toThrow("not bound");
  const stopBrowser = bindFallbackBootPresentation(host("browser", calls));
  try {
    const browserCurtain = mountBootCurtain();
    const stopSkia = bindBootPresentation(host("skia", calls));
    try {
      const skiaCurtain = mountEnteringBootCurtain();
      setBootCurtainReadout(browserCurtain, { label: "Ready", fraction: 1 });
      dismissBootCurtain(skiaCurtain);
      expect(calls).toEqual(["browser:mount", "skia:enter", "browser:readout", "skia:dismiss"]);
    } finally {
      stopSkia();
    }
    dismissBootCurtain(browserCurtain);
    mountBootCurtain();
    expect(calls.slice(-2)).toEqual(["browser:dismiss", "browser:mount"]);
  } finally {
    stopBrowser();
  }
  expect(() => mountBootCurtain()).toThrow("not bound");
});

test("native boot binds one selected host without a browser fallback", () => {
  const calls: string[] = [];
  const selected = host("native", calls);
  const stop = bindBootPresentation(selected);
  try {
    expect(() => bindBootPresentation(selected)).toThrow("already bound");
    const curtain = mountBootCurtain();
    dismissBootCurtain(curtain);
    expect(calls).toEqual(["native:mount", "native:dismiss"]);
  } finally {
    stop();
  }
  expect(() => mountBootCurtain()).toThrow("not bound");
});
