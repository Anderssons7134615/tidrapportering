import test from 'node:test';
import assert from 'node:assert/strict';
import { otherDayHours, validHourText } from '../src/utils/timeEntryHours.ts';

const date = '2026-10-06', userId = 'u1';
const stored = [{ id: 'a', hours: 2, date, userId }, { id: 'b', hours: 3, date, userId }];
const queued = (operation, payload, id) => ({ write: { operation, payload, id }, ownerUserId: userId, hours: payload?.hours });

test('hour inputs accept Swedish and decimal-point notation, without exponents or hidden decimals', () => {
  for (const value of ['7,5', '7.50', ',25', '0,01', '24']) assert.equal(validHourText(value), true);
  for (const value of ['1e1', '7,125', '1.000', '1 2', '-', '3,']) assert.equal(validHourText(value), false);
});

test('known hours project pending changes onto the correct day without double-counting rows', () => {
  const queue = [
    queued('UPDATE', { userId, date, hours: 7 }, 'a'),
    queued('DELETE', undefined, 'b'),
    queued('CREATE', { userId, date, hours: 2 }),
    queued('CREATE', { userId: 'other', date, hours: 10 }),
    queued('CREATE', { userId, date: '2026-10-07', hours: 10 }),
    { ...queued('COPY_DAY', { userId, date }), hours: 1.25 },
    { ...queued('CREATE', { userId, date, hours: 3 }), mayHaveCommitted: true },
    { ...queued('CREATE', { userId, date, hours: 9 }), retryable: false },
  ];
  assert.equal(otherDayHours(stored, queue, userId, date), 10.25);
  assert.equal(otherDayHours(stored, queue, userId, date, 'a'), 3.25);
  assert.equal(otherDayHours(stored, queue, 'other', date), 10);
  assert.equal(otherDayHours(stored, [queued('UPDATE', { date: '2026-10-08' }, 'a')], userId, date), 3);
});

test('pending vacation covers only the target person and Monday through Friday', () => {
  const queue = [queued('WEEK_VACATION', { userId, weekStart: '2026-10-05', hoursPerDay: 8 })];
  assert.equal(otherDayHours([], queue, userId, '2026-10-05'), 8);
  assert.equal(otherDayHours([], queue, userId, '2026-10-09'), 8);
  assert.equal(otherDayHours([], queue, userId, '2026-10-10'), 0);
  assert.equal(otherDayHours([], queue, 'other', date), 0);
});
