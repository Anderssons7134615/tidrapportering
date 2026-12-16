import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import timeEntryRoutes from './timeEntries.js';
import { prisma } from '../lib/prisma.js';
import { randomUUID } from 'node:crypto';

const employee = { id: 'employee-1', email: 'employee@test', role: 'EMPLOYEE', companyId: 'company-a', sessionVersion: 0 };
const row = { id: 'entry-1', userId: employee.id, projectId: 'project-1', activityId: 'activity-1', date: new Date('2026-08-10'), hours: 8, billable: true, note: null, status: 'SUBMITTED', startTime: null, endTime: null, submittedAt: null, approvedAt: null, approverId: null, rejectNote: null, createdAt: new Date(), updatedAt: new Date(), gpsLat: 1, gpsLng: 2, invoiceStatus: 'INVOICED', invoiceReference: 'F-1', approvedHourlyCostSnapshot: 500, approvedBillingRateSnapshot: 900, financialSnapshotCapturedAt: new Date(), offlineActorUserId: employee.id, offlineLocalId: 'local', offlinePayloadHash: 'hash', user: { id: employee.id, name: 'Medarbetare' }, project: { id: 'project-1', name: 'Projekt', code: '1001', site: null, customer: { id: 'customer-1', name: 'Kund' } }, activity: { id: 'activity-1', name: 'Montage', code: 'MONT', category: 'WORK' }, approver: null, attachments: [] };

function assertSafe(value: Record<string, unknown>) {
  for (const field of ['gpsLat', 'gpsLng', 'invoiceStatus', 'invoiceReference', 'approvedHourlyCostSnapshot', 'approvedBillingRateSnapshot', 'financialSnapshotCapturedAt', 'offlineActorUserId', 'offlineLocalId', 'offlinePayloadHash']) assert.equal(field in value, false);
}

test('copy day validates dates, revisions, selection and hours before any writes', async t => {
  const app = Fastify();
  app.decorate('authenticate', async (request: any) => { request.user = employee; });
  await app.register(timeEntryRoutes, { prefix: '/time' });
  t.after(() => app.close());
  const selected = { id: randomUUID(), revision: 1, hours: 2.5 };
  const base = { userId: randomUUID(), sourceDate: '2026-10-25', date: '2026-10-26', rows: [selected], targetRows: [] };
  for (const change of [
    { sourceDate: base.date }, { date: '2026-02-29' }, { targetRows: undefined }, { rows: [] },
    { rows: [selected, selected] }, { rows: [{ ...selected, hours: 0 }] }, { rows: [{ ...selected, hours: 24.01 }] },
    { rows: [{ ...selected, revision: 0 }] }, { rows: [{ ...selected, projectId: randomUUID() }] },
    { rows: [{ ...selected, note: 'ska inte följa med' }] }, { rows: [{ ...selected, billable: false }] },
  ]) {
    const response = await app.inject({ method: 'POST', url: '/time/operations',
      payload: { operation: 'COPY_DAY', requestKey: randomUUID(), payload: { ...base, ...change } } });
    assert.equal(response.statusCode, 400, response.body);
  }
});

test('an empty week identifies a colleague only for managers in the same company', async t => {
  const app = Fastify();
  let actor = { ...employee, id: 'manager', role: 'SUPERVISOR' };
  app.decorate('authenticate', async (request: any) => { request.user = actor; });
  await app.register(timeEntryRoutes, { prefix: '/time' });
  t.after(() => app.close());
  const requested: string[] = [];
  const lookup = prisma.user.findFirst, entries = prisma.timeEntry.findMany;
  const lock = prisma.weekLock.findUnique, approvedLock = prisma.weekLock.findFirst;
  t.after(() => {
    prisma.user.findFirst = lookup;
    prisma.timeEntry.findMany = entries;
    prisma.weekLock.findUnique = lock;
    prisma.weekLock.findFirst = approvedLock;
  });
  (prisma.user as any).findFirst = async ({ where, select }: any) => {
    assert.equal(where.companyId, actor.companyId);
    assert.equal(where.id, employee.id);
    if (actor.role === 'SUPERVISOR' || actor.role === 'ADMIN') assert.deepEqual(select, { id: true, name: true });
    return where.companyId === employee.companyId ? row.user : null;
  };
  (prisma.timeEntry as any).findMany = async ({ where }: any) => { requested.push(where.userId); return []; };
  (prisma.weekLock as any).findUnique = async () => null;
  (prisma.weekLock as any).findFirst = async () => null;
  const read = () => app.inject({ method: 'GET', url: '/time/week/2026-08-10?userId=employee-1' });
  for (const role of ['SUPERVISOR', 'ADMIN']) {
    actor = { ...actor, role };
    const response = await read();
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().weekUser, row.user);
    assert.deepEqual(response.json().entries, []);
  }
  actor = { ...actor, companyId: 'company-b' };
  assert.equal((await read()).statusCode, 404);
  assert.deepEqual(requested, [employee.id, employee.id]);
  actor = { ...employee, id: 'other-employee' };
  const ownWeek = await read();
  assert.equal(ownWeek.statusCode, 200);
  assert.equal(ownWeek.json().weekUser, undefined);
  assert.equal(requested.at(-1), actor.id);
  actor = { ...actor, role: 'ACCOUNTANT' };
  const approvedOnly = await read();
  assert.equal(approvedOnly.statusCode, 200);
  assert.equal(approvedOnly.json().weekUser, undefined);
});

test('employee list, week and detail routes never return raw time-entry fields', async () => {
  const findMany = (prisma.timeEntry as any).findMany;
  const findFirst = (prisma.timeEntry as any).findFirst;
  const findUnique = (prisma.weekLock as any).findUnique;
  (prisma.timeEntry as any).findMany = async () => [row];
  (prisma.timeEntry as any).findFirst = async () => row;
  (prisma.weekLock as any).findUnique = async () => null;
  const app = Fastify();
  app.decorate('authenticate', async (request: any) => { request.user = employee; });
  await app.register(timeEntryRoutes, { prefix: '/api/time-entries' });
  try {
    const list = await app.inject({ method: 'GET', url: '/api/time-entries' });
    const week = await app.inject({ method: 'GET', url: '/api/time-entries/week/2026-08-10' });
    const detail = await app.inject({ method: 'GET', url: '/api/time-entries/entry-1' });
    assertSafe(list.json()[0]); assertSafe(week.json().entries[0]); assertSafe(detail.json());
  } finally {
    (prisma.timeEntry as any).findMany = findMany; (prisma.timeEntry as any).findFirst = findFirst; (prisma.weekLock as any).findUnique = findUnique;
    await app.close();
  }
});
