import assert from 'node:assert/strict';
import test from 'node:test';
import { payrollReview } from '../src/utils/payrollReview.ts';

const user = { id: 'a', name: 'Kim', active: true, role: 'EMPLOYEE' };
const base = {
  from: '2026-12-30', to: '2027-01-05', today: '2027-01-06',
  users: [user], selectedUserId: '', approved: [], unapproved: [],
};
const day = (date, hours, status = 'APPROVED', userId = 'a') => ({ userId, date, hours, status });

test('one approved hour does not hide other missing weekdays across a payroll cutoff and ISO year', () => {
  const [row] = payrollReview({ ...base, approved: [day('2026-12-30T00:00:00.000Z', 1)] });
  assert.equal(row.needsReview, true);
  assert.equal(row.reported, 1);
  assert.equal(row.approved, 1);
  assert.equal(row.missingDays, 4);
  assert.deepEqual(row.weeks.map(week => [week.start, week.missingDays]), [['2026-12-28', 2], ['2027-01-04', 2]]);
});

test('same-day entries, returned, submitted and unsent time sum once, weekends count as hours only', () => {
  const [row] = payrollReview({
    ...base,
    approved: [day('2026-12-30', 5), day('2026-12-30', 2.25), day('2026-12-31', 8), day('2027-01-01', 8)],
    unapproved: [day('2027-01-03', 1, 'SUBMITTED'), day('2027-01-04', 4.25, 'REJECTED'), day('2027-01-04', 2.5, 'DRAFT'), day('2027-01-05', 8, 'SUBMITTED')],
  });
  assert.equal(row.needsReview, true);
  assert.equal(row.missingDays, 0);
  assert.equal(row.reported, 39);
  assert.equal(row.approved, 23.25);
  assert.deepEqual(row.open, { submitted: 9, rejected: 4.25, draft: 2.5, other: 0 });
  assert.deepEqual(row.weeks.map(week => [week.start, week.open.submitted]), [['2026-12-28', 1], ['2027-01-04', 8]]);
});

test('today and future dates never count as missing, incomplete-week exceptions still show pending time', () => {
  const approved = [day('2026-12-30', 8)];
  const [current] = payrollReview({ ...base, approved, today: '2026-12-31' });
  assert.equal(current.needsReview, false);
  assert.deepEqual(current.weeks, []);
  const users = [{ ...user, allowIncompleteWeekApproval: true }];
  assert.equal(payrollReview({ ...base, users, approved })[0].needsReview, false);
  const [pending] = payrollReview({ ...base, users, approved, unapproved: [day('2027-01-05', 3, 'SUBMITTED')] });
  assert.equal(pending.needsReview, true);
  assert.equal(pending.missingDays, 0);
  assert.equal(pending.weeks[0].start, '2027-01-04');
});

test('same-name staff stay separate, active staff without time remain visible and former staff keep actual hours', () => {
  const users = [user, { ...user, id: 'b' }, { ...user, id: 'c', active: false },
    { ...user, id: 'd', active: false }, { ...user, id: 'e', role: 'ACCOUNTANT' }];
  const input = {
    ...base, users, approved: [day('2026-12-30', 8, 'APPROVED', 'c')],
    unapproved: [day('2026-12-30', 2, 'DRAFT', 'b')],
  };
  const rows = payrollReview(input);
  assert.deepEqual(rows.map(row => [row.user.id, row.reported, row.approved]), [['a', 0, 0], ['b', 2, 0], ['c', 8, 8]]);
  assert.equal(rows[2].missingDays, 0);
  for (const id of ['a', 'd']) {
    const selected = payrollReview({ ...input, selectedUserId: id });
    assert.equal(selected.length, 1);
    assert.equal(selected[0].needsReview, true);
    assert.equal(selected[0].reported, 0);
  }
  const [restricted] = payrollReview({ ...base, unapproved: undefined });
  assert.equal(restricted.needsReview, true);
  assert.equal(restricted.missingDays, 0);
  assert.deepEqual(restricted.weeks, []);
});
