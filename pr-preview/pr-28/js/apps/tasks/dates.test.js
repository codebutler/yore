// @ts-nocheck
import { test, expect } from 'bun:test';
import {
  toDateStr, parseDateStr, addDays, dayDiff, formatDue, dueClass, isDue,
} from './dates.js';

const TODAY = '2003-05-26'; // a Monday

test('toDateStr formats local Y-M-D with zero padding', () => {
  expect(toDateStr(new Date(2003, 0, 5))).toBe('2003-01-05');
  expect(toDateStr(new Date(2003, 11, 31))).toBe('2003-12-31');
});

test('parseDateStr round-trips toDateStr', () => {
  const d = parseDateStr('2003-05-26');
  expect(d).not.toBeNull();
  expect(toDateStr(d)).toBe('2003-05-26');
});

test('parseDateStr rejects junk', () => {
  expect(parseDateStr('')).toBeNull();
  expect(parseDateStr(null)).toBeNull();
  expect(parseDateStr('not-a-date')).toBeNull();
  expect(parseDateStr('2003-5-1')).toBeNull(); // requires zero-padding
});

test('addDays crosses month and year boundaries', () => {
  expect(toDateStr(addDays(parseDateStr('2003-05-26'), 1))).toBe('2003-05-27');
  expect(toDateStr(addDays(parseDateStr('2003-01-31'), 1))).toBe('2003-02-01');
  expect(toDateStr(addDays(parseDateStr('2003-12-31'), 1))).toBe('2004-01-01');
  expect(toDateStr(addDays(parseDateStr('2003-05-26'), -1))).toBe('2003-05-25');
});

test('dayDiff is whole-day signed difference', () => {
  expect(dayDiff('2003-05-26', TODAY)).toBe(0);
  expect(dayDiff('2003-05-27', TODAY)).toBe(1);
  expect(dayDiff('2003-05-25', TODAY)).toBe(-1);
  expect(dayDiff('2003-06-05', TODAY)).toBe(10);
  expect(Number.isNaN(dayDiff('bad', TODAY))).toBe(true);
});

test('formatDue uses relative words near today', () => {
  expect(formatDue('2003-05-26', TODAY)).toBe('Today');
  expect(formatDue('2003-05-27', TODAY)).toBe('Tomorrow');
  expect(formatDue('2003-05-25', TODAY)).toBe('Yesterday');
});

test('formatDue uses weekday names within the coming week', () => {
  // +2 days from Monday the 26th is Wednesday the 28th.
  expect(formatDue('2003-05-28', TODAY)).toBe('Wed');
  expect(formatDue('2003-05-31', TODAY)).toBe('Sat');
});

test('formatDue falls back to month/day, with year when different', () => {
  expect(formatDue('2003-07-04', TODAY)).toBe('Jul 4');
  expect(formatDue('2003-05-01', TODAY)).toBe('May 1'); // a past date
  expect(formatDue('2004-01-01', TODAY)).toBe('Jan 1, 2004');
});

test('formatDue returns empty string for no/invalid date', () => {
  expect(formatDue(null, TODAY)).toBe('');
  expect(formatDue('nope', TODAY)).toBe('');
});

test('dueClass flags overdue and today', () => {
  expect(dueClass('2003-05-25', TODAY)).toBe('is-overdue');
  expect(dueClass('2003-05-26', TODAY)).toBe('is-today');
  expect(dueClass('2003-05-27', TODAY)).toBe('');
  expect(dueClass(null, TODAY)).toBe('');
});

test('isDue is true for overdue or due-today only', () => {
  expect(isDue('2003-05-25', TODAY)).toBe(true);
  expect(isDue('2003-05-26', TODAY)).toBe(true);
  expect(isDue('2003-05-27', TODAY)).toBe(false);
  expect(isDue(null, TODAY)).toBe(false);
});
