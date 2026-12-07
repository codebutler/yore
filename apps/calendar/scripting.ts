// scripting.ts — Calendar's cross-app scripting verbs (`docs/app-isolation.md` §4).

import { z } from "../../vendor/zod/zod.mjs";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { verb } from "../../sdk/system/scripting/verb.ts";

const calendarEventSummary = z.object({
  id: z.string(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  location: z.string(),
  category: z.string(),
});

interface CalendarApp {
  addEvent(args: {
    title: string;
    start: string;
    end?: string;
    allDay?: boolean;
    location?: string;
    notes?: string;
    category?: string;
  }): Promise<string>;
  eventsBetween(args: {
    from: string;
    to: string;
  }): Promise<Array<z.infer<typeof calendarEventSummary>>>;
}

export const verbs = {
  addEvent: verb(
    z.object({
      title: z.string(),
      start: z.string(),
      end: z.string().optional(),
      allDay: z.boolean().optional(),
      location: z.string().optional(),
      notes: z.string().optional(),
      category: z.string().optional(),
    }),
    z.string(),
    async (args) => {
      const calendar = (await loadAppModule("calendar")) as CalendarApp;
      return await calendar.addEvent(args);
    },
  ),

  eventsBetween: verb(
    z.object({ from: z.string(), to: z.string() }),
    z.array(calendarEventSummary),
    async (args) => {
      const calendar = (await loadAppModule("calendar")) as CalendarApp;
      return await calendar.eventsBetween(args);
    },
  ),
};
