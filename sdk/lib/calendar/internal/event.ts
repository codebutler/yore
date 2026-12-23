// The event-instance shape the calendar engine reads and expands. Store
// records and expanded recurrence instances both satisfy it (expandEvents
// adds parentId / originalStart on top of the base fields); kept loose (an
// index signature) because event files are plain JSON written by any
// version of Calendar.

export interface CalEvent {
  id?: string;
  parentId?: string;
  title?: string;
  location?: string;
  category?: string;
  allDay?: boolean;
  dtStart: number;
  dtEnd: number;
  originalStart?: number;
  recur?: unknown;
  exdates?: number[];
  overrides?: Record<string, unknown>;
  [key: string]: unknown;
}
