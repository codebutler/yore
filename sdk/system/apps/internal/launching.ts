// The apps that were started and show nothing yet, for the taskbar and the
// pointer to say so. A host whose apps take a moment to come up (each a
// process of its own) tells it of them; elsewhere the list stays empty.
import { signal, untrack, type ReadSignal } from "../../../std/signal.ts";

export interface AppLaunch {
  readonly id: string;
  readonly label: string;
}

const list = signal<readonly AppLaunch[]>([]);
const now = () => untrack(() => list.get());

export const appsLaunching: ReadSignal<readonly AppLaunch[]> = list;

/** Shows an app as starting until the answer is called. */
export function beginLaunch(launch: AppLaunch): () => void {
  const own = { ...launch };
  list.set([...now(), own]);
  return () => {
    if (now().includes(own)) list.set(now().filter((each) => each !== own));
  };
}
