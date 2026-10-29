// Run with `bun scripts/yorenet-relay-health.ts` to remeasure the curated
// list and all Trystero defaults. Network results are advisory, never CI.
import { createEvent, defaultRelayUrls } from "../vendor/trystero/trystero.mjs";
import { YORENET_RELAYS } from "../sdk/system/yorenet/internal/relays.ts";
import { probeRelayDelivery } from "../sdk/system/yorenet/internal/relay-probe.ts";

const urls = [...new Set([...YORENET_RELAYS, ...defaultRelayUrls])];
const results = await Promise.all(
  urls.map(async (url) => ({
    url,
    ...(await probeRelayDelivery(url, createEvent, (target) => new WebSocket(target), 8000)),
  })),
);
for (const result of results.sort((a, b) => a.ms - b.ms))
  console.log(
    `${result.result.padEnd(9)} ${String(result.ms).padStart(5)} ms ${result.url}${result.reason ? ` ${result.reason}` : ""}`,
  );
