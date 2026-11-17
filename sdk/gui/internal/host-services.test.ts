import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { recordingEnvironment } from "../test-environment.ts";
import { Box } from "./widgets/box.ts";
import {
  attachHostServices,
  hostServicesOf,
  memoryWidgetState,
  type UiHostServices,
} from "./host-services.ts";

describe("host services", () => {
  test("an environment has none until they are attached, then reads them back", () => {
    const { environment } = recordingEnvironment(320, true, { host: {} });
    expect(hostServicesOf(environment)).toEqual({});
    environment.dispose();

    const bare = recordingEnvironment(320, true, { host: null });
    expect(hostServicesOf(bare.environment)).toEqual({});
    const widgetState = memoryWidgetState();
    const services: UiHostServices = { widgetState };
    attachHostServices(bare.environment, services);
    expect(hostServicesOf(bare.environment).widgetState).toBe(widgetState);
    bare.environment.dispose();
  });

  test("they are attached once", () => {
    const { environment } = recordingEnvironment(320, true, { host: null });
    attachHostServices(environment, {});
    expect(() => {
      attachHostServices(environment, { widgetState: memoryWidgetState() });
    }).toThrow(/already/);
    expect(hostServicesOf(environment).widgetState).toBeUndefined();
    environment.dispose();
  });

  test("the attached set is the environment's own, not the caller's object", () => {
    const { environment } = recordingEnvironment(320, true, { host: null });
    const services: { widgetState?: ReturnType<typeof memoryWidgetState> } = {};
    attachHostServices(environment, services);
    services.widgetState = memoryWidgetState();
    expect(hostServicesOf(environment).widgetState).toBeUndefined();
    environment.dispose();
  });

  test("they are attached before the environment mounts anything", () => {
    const { environment } = recordingEnvironment(320, true, { host: null });
    environment.mount(new Box());
    expect(environment.mountedRoots).toBe(1);
    expect(() => {
      attachHostServices(environment, {});
    }).toThrow(/before it mounts/);
    expect(hostServicesOf(environment)).toEqual({});
    environment.dispose();
  });

  test("a disposed environment takes none", () => {
    const { environment } = recordingEnvironment(320, true, { host: null });
    environment.dispose();
    expect(() => {
      attachHostServices(environment, {});
    }).toThrow(/disposed/);
  });

  test("an in-memory widget state store reads back what it wrote; null deletes", () => {
    const store = memoryWidgetState();
    expect(store.read("yore-splitter.help")).toBeNull();
    store.write("yore-splitter.help", "240");
    expect(store.read("yore-splitter.help")).toBe("240");
    store.write("yore-splitter.help", null);
    expect(store.read("yore-splitter.help")).toBeNull();
  });
});

describe("recordingEnvironment's sandbox services", () => {
  test("by default: in-memory widget state, recorded windows, nothing else", () => {
    const host = recordingEnvironment();
    const services = hostServicesOf(host.environment);
    requiredFixtureValue(
      services.widgetState,
      "by default: in-memory widget state, recorded windows, nothing else requires services.widgetState",
    ).write("k", "v");
    expect(
      requiredFixtureValue(
        services.widgetState,
        "by default: in-memory widget state, recorded windows, nothing else requires services.widgetState",
      ).read("k"),
    ).toBe("v");
    expect(services.windows).toBeDefined();
    expect(services.dockFloat).toBeUndefined();
    expect(services.files).toBeUndefined();
    expect(services.sessions).toBeUndefined();
    expect(host.windows.presented).toEqual([]);
    host.environment.dispose();
  });

  test("two recording environments do not share widget state", () => {
    const a = recordingEnvironment();
    const b = recordingEnvironment();
    requiredFixtureValue(
      hostServicesOf(a.environment).widgetState,
      "two recording environments do not share widget state requires hostServicesOf(a.environment).widgetState",
    ).write("k", "a");
    expect(
      requiredFixtureValue(
        hostServicesOf(b.environment).widgetState,
        "two recording environments do not share widget state requires hostServicesOf(b.environment).widgetState",
      ).read("k"),
    ).toBeNull();
    a.environment.dispose();
    b.environment.dispose();
  });

  test("given services are attached instead of the defaults", () => {
    const widgetState = memoryWidgetState();
    const host = recordingEnvironment(320, true, { host: { widgetState } });
    expect(hostServicesOf(host.environment)).toEqual({ widgetState });
    host.environment.dispose();
  });
});
