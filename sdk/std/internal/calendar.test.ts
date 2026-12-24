import { expect, test } from "bun:test";
import { LocalDate, now, yyyymmdd } from "../time.ts";
import { useComputerCalendar } from "./calendar.ts";

test("the clock reads 2003, and the computer's own year where Yore is its desktop", () => {
  expect(LocalDate.now().year).toBe(2003);
  const release = useComputerCalendar();
  try {
    const year = new Date().getFullYear();
    expect(LocalDate.now().year).toBe(year);
    expect(yyyymmdd().slice(0, 4)).toBe(String(year));
    expect(Math.abs(Date.now() - now())).toBeLessThan(1000);
  } finally {
    release();
  }
  expect(LocalDate.now().year).toBe(2003);
});
