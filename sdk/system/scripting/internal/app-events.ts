// Script events across processes: what scripts and apps tell each other over
// the bus (`Bus.emit`, an app's declared events, the windows' own) is told to
// the desktop's other programs too, where each app is one of its own.
import { propertyAt } from "../../../std/record.ts";
import { deliverBridgedProperty, deliverBridgedSignal, onAny } from "../../bus.ts";
import { servicePrefix } from "./app-service.ts";
import { safeJsonable } from "./safe-jsonable.ts";
import { isPublicTopic } from "./system-events.ts";

export interface SharedEvent {
  readonly topic: string;
  readonly payload: unknown;
  /** A property's new value, not an event. */
  readonly property: boolean;
}

/** Publishes what happens in this process, and returns what tells it of an
 *  event of another's. */
export function shareEvents(
  /** What this process calls its app. */
  id: string,
  publish: (event: SharedEvent) => void,
): { deliver(event: SharedEvent): void; stop(): void } {
  /** The event being told here, which came from elsewhere. */
  let told: string | null = null;
  const send = (topic: string, payload: unknown, property: boolean) => {
    publish({ topic, payload: safeJsonable(payload) ?? null, property });
  };
  const stop = onAny((topic, payload, kind) => {
    if (topic === told) return;
    if (kind === "signal") {
      // Every process watches the files itself.
      if (isPublicTopic(topic) && !topic.startsWith("vfs.")) send(topic, payload, false);
    } else if (topic.startsWith(servicePrefix(id)))
      void publishes(id).then((service) => {
        if (service) send(topic, payload, true);
      });
  });
  return {
    deliver({ topic, payload, property }) {
      if (
        typeof topic !== "string" ||
        (property ? !/^yore\.[^.]+\./.test(topic) : !isPublicTopic(topic))
      )
        return;
      const outer = told;
      told = topic;
      try {
        if (property) deliverBridgedProperty(topic, payload);
        else deliverBridgedSignal(topic, payload);
      } finally {
        told = outer;
      }
    },
    stop() {
      stop();
    },
  };
}

/** Whether app `id` gives scripts a service, whose properties they may read. */
async function publishes(id: string): Promise<boolean> {
  const { APPS, loadAppModule } = await import("../../apps.ts");
  if (!propertyAt(APPS, id)) return false;
  return !!(await loadAppModule(id)).wrenService;
}
