// A program that is heard, and does not reach the sound server: that would
// also give it the microphone and what other programs play (bubblewrap.ts). It
// writes what it plays into a named pipe, and `pacat`, outside its sandbox,
// plays that.
import { namedEnvironment } from "./guest-program.ts";

/** What the samples in the pipe are, as `pacat` calls them. */
export interface PipedSound {
  readonly format: string;
  readonly rate: number;
  readonly channels: number;
}

/** What `soundIntoPipe` makes of whatever a program plays. */
export const PIPED_SOUND: PipedSound = { format: "s16le", rate: 44100, channels: 2 };

/** ALSA's settings (`ALSA_CONFIG_PATH`) under which all that is played goes
 *  into `pipe`, and there is no microphone. SDL plays through ALSA when
 *  `SDL_AUDIODRIVER` says so. */
export const soundIntoPipe = (pipe: string) => `pcm.!default {
  type plug
  slave {
    pcm "pipe"
    format S16_LE
    rate ${String(PIPED_SOUND.rate)}
    channels ${String(PIPED_SOUND.channels)}
  }
}
pcm.pipe {
  type file
  file ${JSON.stringify(pipe)}
  format raw
  slave.pcm "nothing"
}
pcm.nothing {
  type null
}
`;

/** What `pacat` needs of the environment to reach the sound server. */
export const soundEnvironment = () =>
  namedEnvironment("HOME", "PULSE_SERVER", "PULSE_COOKIE", "PULSE_RUNTIME_PATH");

/** Runs `command`, and plays what comes out of the pipe `sound` while it does. */
export function heard(
  sound: string,
  name: string,
  command: readonly string[],
  { format, rate, channels }: PipedSound = PIPED_SOUND,
): string[] {
  const script = [
    "sound=$1 name=$2; shift 2",
    // A pipe that nobody empties fills, and the program then stands still. So
    // without a player, or without a sound server, what is played is dropped
    // until there is one. The player reads a name as UTF-8 only where that is
    // the character set.
    "play() {",
    // Once this shell is gone, nothing more comes out of the pipe.
    '  while kill -0 "$$" 2>/dev/null; do',
    `    LC_ALL=C.UTF-8 pacat --raw --format=${format} --rate=${String(rate)} --channels=${String(channels)} \\`,
    '      --latency-msec=60 --client-name="$name" --stream-name="$name"',
    "    timeout 2 cat",
    '  done <&"$played" >/dev/null 2>&1',
    "}",
    // Open at both ends, it waits for nobody; and once the program and this
    // shell are gone, the player hears of its end.
    'exec {pipe}<>"$sound" {played}<"$sound"',
    "play {pipe}>&- &",
    "player=$!",
    '"$@" {pipe}>&- {played}<&-',
    "ended=$?",
    'kill "$player" 2>/dev/null',
    'exit "$ended"',
  ].join("\n");
  return ["bash", "-c", script, "heard", sound, name, ...command];
}
