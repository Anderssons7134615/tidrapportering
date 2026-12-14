import assert from 'node:assert/strict';
import test from 'node:test';
import { missingReportingDays, timeReturnPath, validDateKey } from '../src/utils/timeLinks.ts';
import {
  buildDashboardActionRows,
  getDashboardApprovalReminderCount,
  getDashboardPrimaryAction,
  isFridayInStockholm,
} from '../src/utils/dashboardPresentation.ts';

test('fredag i Stockholm styr attestpåminnelsen vid sommartidens dygnsgräns', () => {
  assert.equal(isFridayInStockholm(new Date('2026-07-23T21:59:00Z')), false);
  assert.equal(isFridayInStockholm(new Date('2026-07-23T22:00:00Z')), true);
  assert.equal(isFridayInStockholm(new Date('2026-07-24T21:59:00Z')), true);
  assert.equal(isFridayInStockholm(new Date('2026-07-24T22:00:00Z')), false);
});

test('fredag i Stockholm styr attestpåminnelsen vid vintertidens dygnsgräns', () => {
  assert.equal(isFridayInStockholm(new Date('2026-01-22T22:59:00Z')), false);
  assert.equal(isFridayInStockholm(new Date('2026-01-22T23:00:00Z')), true);
  assert.equal(isFridayInStockholm(new Date('2026-01-23T22:59:00Z')), true);
  assert.equal(isFridayInStockholm(new Date('2026-01-23T23:00:00Z')), false);
});

test('väntande attester räknas på fredagar men döljs övriga dagar', () => {
  assert.equal(getDashboardApprovalReminderCount(4, true, new Date('2026-09-04T10:00:00Z')), 4);
  assert.equal(getDashboardApprovalReminderCount(4, true, new Date('2026-09-03T10:00:00Z')), 0);
  assert.equal(getDashboardApprovalReminderCount(0, true, new Date('2026-09-04T10:00:00Z')), 0);
});

test('medarbetare får ingen attestpåminnelse ens på fredag', () => {
  assert.equal(getDashboardApprovalReminderCount(4, false, new Date('2026-09-04T10:00:00Z')), 0);
});

test('fredag ger chef attest som primär handling och prioriterad rad', () => {
  const primary = getDashboardPrimaryAction({
    isManager: true,
    pendingCount: 10,
    riskCount: 2,
    runningCount: 1,
    now: new Date('2026-09-04T10:00:00Z'),
  });
  const rows = buildDashboardActionRows({
    isManager: true,
    missingWeekdays: [],
    pendingWeeks: [],
    approvalReminderCount: primary.approvalReminderCount,
    riskCount: 2,
    runningCount: 1,
  });

  assert.equal(primary.to, '/approval');
  assert.equal(primary.label, 'Öppna attest');
  assert.equal(rows[0].id, 'pending-approvals');
  assert.equal(rows[0].to, '/approval');
  assert.doesNotMatch(rows[0].title, /10/);
});

test('övriga dagar prioriterar projekt och döljer attest från chefens dashboard', () => {
  const primary = getDashboardPrimaryAction({
    isManager: true,
    pendingCount: 10,
    riskCount: 2,
    runningCount: 1,
    now: new Date('2026-09-03T10:00:00Z'),
  });
  const rows = buildDashboardActionRows({
    isManager: true,
    missingWeekdays: [],
    pendingWeeks: [],
    approvalReminderCount: primary.approvalReminderCount,
    riskCount: 2,
    runningCount: 1,
  });

  assert.equal(primary.to, '/projects');
  assert.equal(primary.label, 'Öppna projekt');
  assert.equal(rows.some((row) => row.id === 'pending-approvals'), false);
  assert.equal(rows.find((row) => row.id === 'manager-projects')?.to, '/projects');
  assert.equal(rows.some((row) => /risk|saknar budget/i.test(row.title)), false);
  assert.equal(rows.some((row) => row.to === '/project-economy'), false);
  assert.equal(rows.some((row) => row.tone === 'red'), false);
});

test('medarbetarens primära handling och prioriteringar innehåller aldrig attest', () => {
  const primary = getDashboardPrimaryAction({
    isManager: false,
    pendingCount: 10,
    riskCount: 2,
    runningCount: 1,
    now: new Date('2026-09-04T10:00:00Z'),
  });
  const rows = buildDashboardActionRows({
    isManager: false,
    missingWeekdays: [{ date: '2026-09-03', label: 'torsdag 3 sep.', weekStart: '2026-08-31' }],
    pendingWeeks: ['2026-08-24'],
    approvalReminderCount: primary.approvalReminderCount,
    riskCount: 2,
    runningCount: 1,
  });

  assert.equal(primary.to, '/time-entry');
  assert.equal(rows.some((row) => row.to === '/approval'), false);
});

test('every missing weekday links to its own date and the right week, including a year boundary', () => {
  const missing = missingReportingDays('2026-12-28', new Set(['2026-12-28']), new Date('2026-12-31T23:01:00Z'));
  const rows = buildDashboardActionRows({ isManager: false, missingWeekdays: missing, approvalReminderCount: 0, pendingWeeks: [] });
  assert.deepEqual(rows.map(row => new URL(row.to, 'http://localhost').searchParams.get('date')),
    ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
  assert.ok(rows.every(row => new URL(row.to, 'http://localhost').searchParams.get('return') === '/week?date=2026-12-28'));
  assert.match(rows[0].title, /Fyll i tisdag 29 dec/);
  assert.equal(missingReportingDays('2026-12-07', new Set(), new Date('2026-12-08T22:59:59Z')).length, 2);
  assert.equal(missingReportingDays('2026-12-07', new Set(), new Date('2026-12-12T10:00:00Z')).length, 5);
});

test('time reports reject rolled-over dates and foreign return destinations', () => {
  assert.equal(validDateKey('2026-02-29'), false);
  assert.equal(validDateKey('2028-02-29'), true);
  for (const unsafe of ['//example.com', '/projects/../profile', 'https://example.com', '/week-other', '/projects/']) {
    assert.equal(timeReturnPath(unsafe), null);
  }
  for (const path of ['/approval', '/team-week?date=2026-12-07', '/projects/p-1?tab=hours&q=A%26B', '/week?date=2026-12-07']) {
    assert.equal(timeReturnPath(path), path);
  }
});
