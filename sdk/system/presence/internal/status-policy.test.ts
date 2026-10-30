import { expect, test } from "bun:test";
import { initialStatus, reduceStatus, visibleStatus } from "./status-policy.ts";

const meeting = { until: new Date(2026, 9, 29, 15).getTime(), label: null };
const titled = { ...meeting, label: "Planning" };
const view = (state: ReturnType<typeof initialStatus>) =>
  visibleStatus(state, meeting.until - 60_000);

test("meeting auto away is opt-in and restores the prior idle or available status", () => {
  let state = initialStatus();
  state = reduceStatus(state, { type: "meeting", meeting });
  expect(view(state)).toEqual({ status: "available", awayMsg: "" });
  state = reduceStatus(state, { type: "preferences", autoAway: true, shareMeetings: true });
  expect(view(state)).toEqual({ status: "away", awayMsg: "In a meeting until 3:00 PM" });
  state = reduceStatus(state, { type: "meeting", meeting: null });
  expect(view(state)).toEqual({ status: "available", awayMsg: "" });
  state = reduceStatus(state, { type: "meeting", meeting });
  state = reduceStatus(state, { type: "preferences", autoAway: false, shareMeetings: true });
  expect(view(state)).toEqual({ status: "available", awayMsg: "" });
  state = reduceStatus(state, { type: "meeting", meeting: null });
  state = reduceStatus(state, { type: "preferences", autoAway: true, shareMeetings: true });
  state = reduceStatus(state, { type: "idle" });
  state = reduceStatus(state, { type: "meeting", meeting });
  expect(view(state).status).toBe("away");
  state = reduceStatus(state, { type: "meeting", meeting: null });
  expect(view(state)).toEqual({ status: "idle", awayMsg: "" });
});

test("manual choice suspends auto away through overlapping meeting updates", () => {
  let state = reduceStatus(initialStatus(), {
    type: "preferences",
    autoAway: true,
    shareMeetings: true,
  });
  state = reduceStatus(state, { type: "meeting", meeting });
  state = reduceStatus(state, { type: "manual", status: "available", awayMsg: "" });
  state = reduceStatus(state, { type: "meeting", meeting: titled });
  expect(view(state)).toEqual({ status: "available", awayMsg: "" });
  state = reduceStatus(state, { type: "meeting", meeting: null });
  state = reduceStatus(state, { type: "meeting", meeting: titled });
  expect(view(state)).toEqual({ status: "away", awayMsg: "Planning · until 3:00 PM" });
});

test("Invisible and manual Away are untouched; title and sharing remain private", () => {
  let state = reduceStatus(initialStatus(), {
    type: "preferences",
    autoAway: true,
    shareMeetings: true,
  });
  state = reduceStatus(state, { type: "manual", status: "invisible", awayMsg: "" });
  state = reduceStatus(state, { type: "meeting", meeting: titled });
  expect(view(state)).toEqual({ status: "invisible", awayMsg: "" });
  state = reduceStatus(state, { type: "manual", status: "away", awayMsg: "Back soon" });
  expect(view(state)).toEqual({ status: "away", awayMsg: "Back soon" });
  state = reduceStatus(state, { type: "meeting", meeting: null });
  state = reduceStatus(state, { type: "manual", status: "available", awayMsg: "" });
  state = reduceStatus(state, { type: "meeting", meeting });
  expect(view(state).awayMsg).not.toContain("Planning");
  state = reduceStatus(state, { type: "preferences", autoAway: true, shareMeetings: false });
  expect(view(state)).toEqual({ status: "away", awayMsg: "" });
});

test("screensaver and idle activity compose with meeting override", () => {
  let state = reduceStatus(initialStatus(), {
    type: "preferences",
    autoAway: true,
    shareMeetings: true,
  });
  state = reduceStatus(state, { type: "meeting", meeting });
  state = reduceStatus(state, {
    type: "saver",
    active: true,
    awayMsg: "Away from keyboard (screen saver).",
  });
  expect(view(state)).toEqual({ status: "away", awayMsg: "Away from keyboard (screen saver)." });
  state = reduceStatus(state, { type: "saver", active: false });
  expect(view(state).awayMsg).toBe("In a meeting until 3:00 PM");
  state = reduceStatus(state, { type: "meeting", meeting: null });
  state = reduceStatus(state, { type: "idle" });
  state = reduceStatus(state, { type: "activity" });
  expect(view(state).status).toBe("available");
  state = reduceStatus(state, { type: "manual", status: "idle", awayMsg: "" });
  state = reduceStatus(state, { type: "saver", active: true, awayMsg: "Screen saver" });
  expect(view(state)).toEqual({ status: "away", awayMsg: "Screen saver" });
  state = reduceStatus(state, { type: "saver", active: false });
  expect(view(state)).toEqual({ status: "idle", awayMsg: "" });
});
