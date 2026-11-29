// The Wayland compositor's worker: Greenfield's session (greenfield-session.ts)
// behind the message protocol in greenfield-protocol.ts. Commands that arrive
// while it boots wait for it, in order.
import type { GreenfieldCommand, GreenfieldEvent } from "./greenfield-protocol.ts";
import { startGreenfieldSession } from "./greenfield-session.ts";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GreenfieldCommand>) => void) | null;
  postMessage(message: GreenfieldEvent, transfer?: Transferable[]): void;
};

const post = (event: GreenfieldEvent, transfer: Transferable[] = []) => {
  scope.postMessage(event, transfer);
};

let handle: ((command: GreenfieldCommand) => void) | null = null;
const queued: GreenfieldCommand[] = [];

scope.onmessage = ({ data }) => {
  if (handle) {
    handle(data);
    return;
  }
  if (data.type !== "boot") return void queued.push(data);
  startGreenfieldSession(data, post).then(
    (run) => {
      handle = run;
      for (const command of queued.splice(0)) run(command);
    },
    (error: unknown) => {
      post({ type: "failed", message: error instanceof Error ? error.message : String(error) });
    },
  );
};
