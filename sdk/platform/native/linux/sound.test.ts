import { expect, test } from "bun:test";
import {
  channelVolumes,
  followAgainAfter,
  openLinuxSound,
  parseDevices,
  parseListening,
  parsePrograms,
} from "./sound.ts";

const BUDS = "bluez_output.38_18_4C_AA_BB_CC.1";
const PCI = "alsa_output.pci";
const USB = "alsa_output.usb";
const FULL = 65536;

type Volumes = Record<string, number>;
const volume = (channels: Volumes) =>
  Object.fromEntries(
    Object.entries(channels).map(([name, of]) => [name, { value: Math.round(of * FULL) }]),
  );
/** As `pactl` works it out. */
const balance = (left: number, right: number) =>
  left === right ? 0 : left > right ? right / left - 1 : 1 - left / right;

const device = (
  name: string,
  description: string,
  type: string,
  properties: Record<string, string> = {},
  availability = "available",
) => ({
  name,
  description,
  properties,
  mute: false,
  volume: volume({ "front-left": 1, "front-right": 1 }),
  balance: 0,
  ports: type ? [{ name: "port", type, availability }] : [],
  active_port: type ? "port" : null,
});
const internal = { "device.form_factor": "internal" };
const SINKS = [
  device(PCI, "Built-in Audio Analog Stereo", "Speaker", internal),
  device("alsa_output.hdmi", "Built-in Audio HDMI", "HDMI", internal, "not available"),
  device(USB, "Desk DAC", "Analog"),
  device(BUDS, "Field Buds", "Headset", { "api.bluez5.address": "38:18:4C:AA:BB:CC" }),
  device("auto_null", "Dummy Output", ""),
];
const names = { speakers: "Built-in speakers", headphones: "Headphones" };
const even = { volume: 1, muted: false, balance: 0 };

test("the outputs are what sound can come out of now, and one is in use", () => {
  const other = { builtIn: false, bluetooth: null, chosen: false, level: even };
  expect(parseDevices(JSON.stringify(SINKS), BUDS, names)).toEqual([
    { ...other, id: PCI, label: "Built-in speakers", kind: "speakers", builtIn: true },
    { ...other, id: USB, label: "Desk DAC", kind: "other" },
    {
      ...other,
      id: BUDS,
      label: "Field Buds",
      kind: "headphones",
      bluetooth: "38:18:4C:AA:BB:CC",
      chosen: true,
    },
  ]);
  const [screen] = parseDevices(JSON.stringify(SINKS.slice(1, 2)), "alsa_output.hdmi", names);
  expect(screen).toMatchObject({ kind: "screen", chosen: true });
  expect(parseDevices("not JSON", "", names)).toEqual([]);
});

test("a microphone in one channel has no balance, and hearing an output is none", () => {
  const webcam = { ...device("mic", "Webcam", ""), volume: volume({ mono: 0.4 }), mute: true };
  const monitor = device("desk.monitor", "Monitor of Desk", "", { "device.class": "monitor" });
  expect(parseDevices(JSON.stringify([monitor, webcam]), "mic", names)).toMatchObject([
    { id: "mic", label: "Webcam", level: { volume: 0.4, muted: true, balance: null } },
  ]);
});

test("a program is called by its own name, and says what it plays", () => {
  const stream = (index: number, properties: Record<string, string>) => ({
    index,
    properties,
    mute: false,
    balance: 0,
    volume: volume({ "front-left": 1.5, "front-right": 1.5 }),
  });
  const programs = parsePrograms(
    JSON.stringify([
      stream(7, { "application.name": "Firefox", "media.name": "A movie" }),
      stream(8, { "application.process.binary": "aplay", "media.name": "aplay" }),
      stream(9, {}),
    ]),
  );
  expect(programs).toMatchObject([
    { id: "7", label: "Firefox", plays: "A movie", level: { volume: 1 } },
    { id: "8", label: "aplay", plays: "" },
  ]);
});

test("the balance takes from the other side", () => {
  const sides = ["front-left", "front-right", "lfe"];
  const at = (shift: number) => channelVolumes(sides, { ...even, volume: 0.5, balance: shift });
  expect(at(0)).toEqual(["32768", "32768", "32768"]);
  expect(at(0.5)).toEqual(["16384", "32768", "32768"]);
  expect(at(-1)).toEqual(["32768", "0", "32768"]);
});

/** A sound server, with what the test does to it. */
function pipewire(options: { deaf?: boolean; follow?: boolean; answers?: () => boolean } = {}) {
  let chosen = PCI;
  let say: ((line: string) => void) | null = null;
  const sinks = structuredClone(SINKS);
  const ran: string[] = [];
  const sound = openLinuxSound({
    follow: options.follow ?? false,
    retryMs: 1,
    changes(heard) {
      say = heard;
      return () => {
        say = null;
      };
    },
    async run(given) {
      const args = given.filter((each) => each !== "--");
      if (options.answers?.() === false) return "";
      const [verb = "", name, ...values] = args;
      if (verb.startsWith("set-")) {
        ran.push(args.join(" "));
        // It takes a moment, and does it a moment after it was told.
        await Bun.sleep(2);
        const sink = sinks.find((each) => each.name === name);
        if (verb === "set-default-sink" && !options.deaf)
          setTimeout(() => (chosen = name ?? ""), 20);
        if (verb === "set-sink-volume" && sink) {
          const [left = 0, right = left] = values.map((each) => Number(each) / FULL);
          sink.volume = volume({ "front-left": left, "front-right": right });
          sink.balance = balance(left, right);
        }
        if (verb === "set-sink-mute" && sink) sink.mute = values[0] === "1";
        say?.("Event 'change' on sink #50");
        return "";
      }
      if (args.includes("info")) return JSON.stringify({ default_sink_name: chosen });
      return JSON.stringify(args.includes("sinks") ? sinks : []);
    },
  });
  return {
    sound,
    ran,
    output: () => sound.devices()?.outputs.find((each) => each.chosen),
    following: () => say !== null,
    changedElsewhere: (id: string) => {
      chosen = id;
      say?.("Event 'change' on server #4294967295");
    },
    louder: (id: string, to: number) => {
      const sink = sinks.find((each) => each.name === id);
      if (sink) sink.volume = volume({ "front-left": to, "front-right": to });
      say?.("Event 'change' on sink #50");
    },
  };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 1000 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

test("the volume is asked for until there is one", async () => {
  let asked = 0;
  // Four questions are one time: the sound is not there the first two.
  const { sound } = pipewire({ answers: () => ++asked > 4 });
  const heard: unknown[] = [];
  sound.subscribe(() => heard.push(sound.read()));
  expect(sound.read()).toBeNull();
  await until(() => heard.length > 0);
  expect(heard).toEqual([{ volume: 1, muted: false }]);
  sound.dispose();
});

test("a computer without sound is not asked for ever, nor is one that is slow silent", async () => {
  for (const answer of ["", null]) {
    let asked = 0;
    const sound = openLinuxSound({
      follow: false,
      retryMs: 0,
      run(args) {
        if (args.includes("info")) asked++;
        return Promise.resolve(answer);
      },
    });
    expect(sound.read()).toBeNull();
    await until(() => asked >= 9);
    await Bun.sleep(40);
    expect(asked).toBe(9);
    sound.dispose();
  }
});

test("the volume is that of the output in use, and leaves its balance alone", async () => {
  const { sound, output, ran } = pipewire();
  sound.subscribeDevices(() => {});
  await until(() => output() !== undefined);
  sound.setLevel({ kind: "output", id: PCI }, { balance: 0.5 });
  expect(output()?.level.balance).toBe(0.5);
  // A drag: the first and the last are sent.
  for (const to of [0.8, 0.7, 0.6, 0.4]) sound.set(to);
  expect(sound.read()).toEqual({ volume: 0.4, muted: false });
  await until(() => ran.length > 1);
  await Bun.sleep(200);
  expect(ran.at(0)).toBe(`set-sink-volume ${PCI} 32768 65536`);
  expect(ran.at(-1)).toBe(`set-sink-volume ${PCI} 13107 26214`);
  expect(ran).toHaveLength(2);
  expect(output()?.level).toEqual({ volume: 0.4, muted: false, balance: 0.5 });
  sound.setMuted(true);
  await Bun.sleep(150);
  expect(output()?.level.muted).toBe(true);
  sound.dispose();
});

test("the desktop hears a volume that another program sets", async () => {
  const { sound, changedElsewhere, louder } = pipewire({ follow: true });
  sound.read();
  await Bun.sleep(5);
  const heard: unknown[] = [];
  sound.subscribe(() => heard.push(sound.read()));
  // Another output, as loud as the one before: no news.
  changedElsewhere(USB);
  await Bun.sleep(120);
  expect(heard).toEqual([]);
  louder(USB, 0.25);
  await until(() => heard.length > 0);
  expect(heard).toEqual([{ volume: 0.25, muted: false }]);
  sound.dispose();
});

test("the devices are followed while somebody looks, and no longer", async () => {
  const { sound, output, following, changedElsewhere } = pipewire();
  expect(following()).toBe(false);
  let heard = 0;
  const stop = sound.subscribeDevices(() => heard++);
  expect(following()).toBe(true);
  await until(() => heard > 0);
  expect([output()?.id, heard]).toEqual([PCI, 1]);
  changedElsewhere(BUDS);
  await until(() => heard > 1);
  expect([output()?.id, heard]).toEqual([BUDS, 2]);
  stop();
  expect(following()).toBe(false);
  sound.dispose();
});

test("without a sound server the wait to follow it grows, and is short again after one ran", () => {
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) waits.push(followAgainAfter(waits.at(-1) ?? 0, 20));
  expect(waits).toEqual([5000, 10_000, 20_000, 30_000, 30_000, 30_000]);
  expect(followAgainAfter(30_000, 60_000)).toBe(5000);
});

test("another output is chosen, and one that has gone is said to have", async () => {
  const { sound, output } = pipewire();
  sound.subscribeDevices(() => {});
  await sound.chooseOutput(USB);
  expect(output()?.id).toBe(USB);
  expect(await sound.chooseOutput("gone").catch(String)).toContain("no longer connected");
  sound.dispose();
  const deaf = pipewire({ deaf: true }).sound;
  deaf.subscribeDevices(() => {});
  expect(await deaf.chooseOutput(BUDS).catch(String)).toContain("Couldn’t switch to this device");
  deaf.dispose();
});

test("who hears the microphone now, and not who waits or records what plays", () => {
  const sources = [
    { index: 1, name: "mic", properties: { "device.class": "sound" } },
    { index: 2, name: "desk.monitor", properties: { "device.class": "monitor" } },
  ];
  const stream = (name: string, source: number, corked = false) => ({
    source,
    corked,
    properties: name ? { "application.name": name } : {},
  });
  const heard = [
    stream("Firefox", 1),
    stream("Firefox", 1),
    stream("Recorder", 2),
    stream("Meeting", 1, true),
    stream("", 1),
  ];
  expect(parseListening(JSON.stringify(heard), JSON.stringify(sources))).toEqual([
    { program: "Firefox", input: "mic" },
    { program: "A program", input: "mic" },
  ]);
});
