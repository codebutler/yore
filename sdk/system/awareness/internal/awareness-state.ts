// Bus-backed awareness snapshot + publishers. DOM-free (bus only) so unit
// tests and nodom apps can set/get without pulling window-manager.

import { property as busProperty } from "../../bus.ts";
import { now } from "../../../std/time.ts";
import {
  DOC_TEXT_CAP,
  emptySnapshot,
  truncateDocText,
  type AwarenessCalendar,
  type AwarenessDocument,
  type AwarenessSnapshot,
} from "./awareness-model.ts";

export const TOPIC_AWARENESS = "yore.awareness";

export const awarenessProp = busProperty(TOPIC_AWARENESS, emptySnapshot());

let reports = 0;

/** A desktop that tells what the user does calls this as it begins; the
 *  function it answers with ends that. */
export function reportAwareness(): () => void {
  reports++;
  let over = false;
  return () => {
    if (!over) reports--;
    over = true;
  };
}

/** Whether this desktop tells what the user does. An app that is a program of
 *  its own hears only of itself. */
export const isAwarenessReported = (): boolean => reports > 0;

function patch(partial: Partial<AwarenessSnapshot>): void {
  const cur = awarenessProp.get();
  awarenessProp.set({
    ...cur,
    ...partial,
    updatedAt: Date.now(),
  });
}

export function getAwareness(): AwarenessSnapshot {
  return awarenessProp.get();
}

export function setMailUnread(count: number): void {
  const n = Math.max(0, count | 0);
  const cur = awarenessProp.get();
  if (cur.mail.unread === n) return;
  patch({ mail: { unread: n } });
}

export function setTasksDueToday(count: number): void {
  const n = Math.max(0, count | 0);
  const cur = awarenessProp.get();
  if (cur.tasks.dueToday === n) return;
  patch({ tasks: { dueToday: n } });
}

export function setCalendarAwareness(next: AwarenessCalendar): void {
  const cur = awarenessProp.get();
  const a = cur.calendar;
  const sameNext =
    (a.nextEvent === null && next.nextEvent === null) ||
    (!!a.nextEvent &&
      !!next.nextEvent &&
      a.nextEvent.title === next.nextEvent.title &&
      a.nextEvent.dtStart === next.nextEvent.dtStart);
  if (a.eventsToday === next.eventsToday && sameNext) return;
  patch({
    calendar: {
      eventsToday: next.eventsToday,
      nextEvent: next.nextEvent
        ? { title: next.nextEvent.title, dtStart: next.nextEvent.dtStart }
        : null,
    },
  });
}

export function setDocumentContext(doc: AwarenessDocument): void {
  patch({
    document: {
      appId: doc.appId,
      path: doc.path,
      title: doc.title,
      dirty: doc.dirty,
      text: truncateDocText(doc.text || ""),
      selection: doc.selection ? truncateDocText(doc.selection, 2_000) : null,
    },
  });
}

export function clearDocumentContext(appId?: string): void {
  const cur = awarenessProp.get();
  if (!cur.document) return;
  if (appId && cur.document.appId !== appId) return;
  patch({ document: null });
}

/** Minutes until dtStart on the era-pinned clock (calendar / tips). */
export function minutesUntilEra(dtStart: number): number {
  return Math.round((dtStart - now()) / 60_000);
}

export { DOC_TEXT_CAP, truncateDocText, emptySnapshot };
export type {
  AwarenessCalendar,
  AwarenessDocument,
  AwarenessFocus,
  AwarenessSnapshot,
} from "./awareness-model.ts";
