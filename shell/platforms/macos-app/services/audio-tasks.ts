// Audio tasks (a MIDI synthesizer's graph, Amp's backends): each runs in an
// audio graph worker of its own, which renders blocks the sound output
// plays. A packaged app's graph worker carries the tasks the app starts,
// compiled in (scripts/native/scriptc/standalone/audio-tasks.ts). Given to
// an app whose code reaches sdk/platform/audio-task.ts.

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { bindAudioTasks } from "../../../../sdk/platform/audio-task.ts";
import { nativeAudioTasks } from "../../../../sdk/platform/native/audio/tasks.ts";
import { packagedResourceRoot } from "../packaged-resources.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindTasks: SingleAppBinding = ({ audio, platformName }) => {
  if (!audio)
    return bindSeam("bindAudioTasks", () =>
      bindAudioTasks(() => unavailable("Sound", platformName)),
    );
  const tasks = nativeAudioTasks(audio(), packagedResourceRoot());
  const release = bindSeam("bindAudioTasks", () => bindAudioTasks(tasks.create));
  return async () => {
    release();
    await tasks.dispose();
  };
};
export default bindTasks;
