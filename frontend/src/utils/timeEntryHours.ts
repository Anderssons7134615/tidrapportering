import type { TimeEntry } from '../types';
import type { PendingEntry } from '../stores/offlineStore';
import { parseDateOnlyLocal, toDateInputValue } from './format.ts';

export function validHourText(value: string) {
  return /^(?:\d+(?:[,.]\d{1,2})?|[,.]\d{1,2})$/.test(value.trim());
}

// The caller supplies only the signed-in account's queue. Leave ambiguous retries
// to the server: an unacknowledged operation may already be in the fetched rows.
export function otherDayHours(
  entries: TimeEntry[], queue: PendingEntry[], userId: string, date: string, editingId?: string | null,
) {
  const rows = new Map(entries.filter(row => row.id !== editingId && row.userId === userId && toDateInputValue(row.date) === date)
    .map(row => [row.id, row.hours]));
  let added = 0;
  for (const pending of queue) {
    if (pending.retryable === false || pending.mayHaveCommitted) continue;
    const write = pending.write;
    if (write?.operation === 'DELETE') {
      rows.delete(write.id);
    } else if (write?.operation === 'UPDATE') {
      if (write.id === editingId) continue;
      const { payload } = write;
      if ((payload.userId && payload.userId !== userId) || (payload.date && payload.date !== date)) {
        rows.delete(write.id);
      } else if (payload.hours != null && (rows.has(write.id) || (payload.userId === userId && payload.date === date))) {
        rows.set(write.id, payload.hours);
      }
    } else if (write?.operation === 'WEEK_VACATION') {
      if (write.payload.userId !== userId) continue;
      const monday = parseDateOnlyLocal(write.payload.weekStart);
      monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      const first = toDateInputValue(monday);
      monday.setDate(monday.getDate() + 4);
      if (date >= first && date <= toDateInputValue(monday)) added += write.payload.hoursPerDay;
    } else {
      const target = write?.payload || pending;
      if ((target.userId || pending.ownerUserId) === userId && target.date === date) added += pending.hours;
    }
  }
  for (const hours of rows.values()) added += hours;
  return added;
}
