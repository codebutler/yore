import { expect, test } from "bun:test";
import { on } from "../../bus.ts";
import {
  RECENT_MS,
  TOPIC_SHARING_REQUEST,
  clearSharingClients,
  hearSharingClients,
  noteSharingRequest,
  recentSharingClients,
} from "./activity.ts";
import { now } from "../../../std/time.ts";

test("a neighbor counts as connected for RECENT_MS after its last request", () => {
  clearSharingClients();
  const heard: unknown[] = [];
  const off = on(TOPIC_SHARING_REQUEST, (client) => heard.push(client));
  noteSharingRequest("files", "peer-a", "ada-pc", "");
  noteSharingRequest("web", "peer-b", "", "");
  noteSharingRequest("files", "peer-a", "ada-pc", "");
  off();
  expect(heard.length).toBe(3);
  const t = now();
  expect(recentSharingClients(t).map((c) => [c.service, c.peer])).toEqual([
    ["files", "peer-a"],
    ["web", "peer-b"],
  ]);
  expect(recentSharingClients(t + RECENT_MS + 1)).toEqual([]);
  noteSharingRequest("web", "peer-b", "", "");
  clearSharingClients("web");
  expect(recentSharingClients()).toEqual([]);
});

test("what another process noted is heard once", () => {
  clearSharingClients();
  const heard: string[] = [];
  const off = on(TOPIC_SHARING_REQUEST, (client) => {
    heard.push((client as { peer: string }).peer);
  });
  const visit = { service: "web", peer: "peer-a", name: "", key: "", at: now() } as const;
  hearSharingClients([visit]);
  hearSharingClients([{ ...visit, peer: "peer-b", at: visit.at + 1 }, visit]);
  off();
  expect(heard).toEqual(["peer-a", "peer-b"]);
  clearSharingClients();
});
