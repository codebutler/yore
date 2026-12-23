import { expect, test } from "bun:test";
import { openLinuxSound, parseOutputs } from "./sound.ts";

const BUDS = "bluez_output.38_18_4C_AA_BB_CC.1";
const sink = (
  name: string,
  description: string,
  type: string,
  properties: Record<string, string> = {},
  availability = "available",
) => ({
  name,
  description,
  properties,
  ports: type ? [{ name: "port", type, availability }] : [],
  active_port: type ? "port" : null,
});
const internal = { "device.form_factor": "internal" };
const SINKS = [
  sink("alsa_output.pci", "Built-in Audio Analog Stereo", "Speaker", internal),
  sink("alsa_output.hdmi", "Built-in Audio HDMI", "HDMI", internal, "not available"),
  sink("alsa_output.usb", "Desk DAC", "Analog"),
  sink(BUDS, "Field Buds", "Headset", { "api.bluez5.address": "38:18:4C:AA:BB:CC" }),
  sink("auto_null", "Dummy Output", ""),
];
const info = (chosen: string) => JSON.stringify({ default_sink_name: chosen });

test("the outputs are what sound can come out of now, and one is in use", () => {
  expect(parseOutputs(JSON.stringify(SINKS), info(BUDS))).toEqual([
    {
      id: "alsa_output.pci",
      label: "Built-in speakers",
      kind: "speakers",
      builtIn: true,
      bluetooth: null,
      chosen: false,
    },
    {
      id: "alsa_output.usb",
      label: "Desk DAC",
      kind: "other",
      builtIn: false,
      bluetooth: null,
      chosen: false,
    },
    {
      id: BUDS,
      label: "Field Buds",
      kind: "headphones",
      builtIn: false,
      bluetooth: "38:18:4C:AA:BB:CC",
      chosen: true,
    },
  ]);
  const [screen] = parseOutputs(JSON.stringify(SINKS.slice(1, 2)), info("alsa_output.hdmi"));
  expect(screen).toMatchObject({ kind: "screen", chosen: true });
  expect(parseOutputs("", "not JSON")).toEqual([]);
});

function pipewire(options: { deaf?: boolean } = {}) {
  let chosen = "alsa_output.pci";
  let say: ((line: string) => void) | null = null;
  const sound = openLinuxSound({
    follow: false,
    changes(heard) {
      say = heard;
      return () => {
        say = null;
      };
    },
    run(command, args) {
      if (args[0] === "set-default-sink" && !options.deaf)
        // It does so a moment after it was told.
        setTimeout(() => (chosen = args[1] ?? ""), 20);
      const answer = args.includes("info") ? info(chosen) : JSON.stringify(SINKS);
      return Promise.resolve(command === "pactl" ? answer : "");
    },
  });
  const inUse = () => sound.devices()?.outputs.find((each) => each.chosen)?.id;
  return {
    sound,
    inUse,
    following: () => say !== null,
    changedElsewhere: (id: string) => {
      chosen = id;
      say?.("Event 'change' on server #4294967295");
    },
  };
}

test("the devices are followed while somebody looks, and no longer", async () => {
  const { sound, inUse, following, changedElsewhere } = pipewire();
  expect(following()).toBe(false);
  let heard = 0;
  const stop = sound.subscribeDevices(() => heard++);
  expect(following()).toBe(true);
  await Bun.sleep(5);
  expect([inUse(), heard]).toEqual(["alsa_output.pci", 1]);
  changedElsewhere(BUDS);
  await Bun.sleep(150);
  expect([inUse(), heard]).toEqual([BUDS, 2]);
  stop();
  expect(following()).toBe(false);
  sound.dispose();
});

test("another output is chosen, and one that has gone is said to have", async () => {
  const { sound, inUse } = pipewire();
  sound.subscribeDevices(() => {});
  await sound.chooseOutput("alsa_output.usb");
  expect(inUse()).toBe("alsa_output.usb");
  expect(await sound.chooseOutput("gone").catch(String)).toContain("no longer there");
  sound.dispose();
  const deaf = pipewire({ deaf: true }).sound;
  deaf.subscribeDevices(() => {});
  expect(await deaf.chooseOutput(BUDS).catch(String)).toContain("does not go there");
  deaf.dispose();
});
