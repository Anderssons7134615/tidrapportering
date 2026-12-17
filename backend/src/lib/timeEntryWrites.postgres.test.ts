import test, { after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { createOfflineTimeEntryPayloadHash } from './offlineSync.js';

const localUrl = 'postgresql://time_write_test:time_write_test@127.0.0.1:65434/tidapp_time_write_test';
if (process.env.TIME_WRITE_TEST_DATABASE_URL !== localUrl) throw new Error('Only the disposable time-write fixture on 127.0.0.1:65434 is allowed.');
process.env.DATABASE_URL = localUrl;
const { prisma: db } = await import('./prisma.js');
const { createTimeEntryWriteService } = await import('./timeEntryWrites.js');
const { default: timeRoutes } = await import('../routes/timeEntries.js');
const { default: userRoutes } = await import('../routes/users.js');
const { default: weekRoutes } = await import('../routes/weekLocks.js');
after(() => db.$disconnect());

async function setup(t: TestContext) {
  const identity = await db.$queryRaw<any[]>`SELECT current_database() AS db, current_user AS usr, host(inet_server_addr()) AS host, inet_server_port() AS port`;
  assert.deepEqual(identity, [{ db: 'tidapp_time_write_test', usr: 'time_write_test', host: '127.0.0.1', port: 65434 }]);
  const company = await db.company.create({ data: { name: 'SYNTHETIC TIME TEST' } });
  const user = await db.user.create({ data: { name: 'TEST', email: `${randomUUID()}@test.invalid`, password: 'TEST', role: 'ADMIN', companyId: company.id } });
  const actor = { id: user.id, companyId: company.id, role: user.role };
  const project = await db.project.create({ data: { companyId: company.id, code: 'TEST', name: 'TEST' } });
  const activity = await db.activity.create({ data: { companyId: company.id, code: 'WORK', name: 'TEST', category: 'WORK' } });
  await db.activity.create({ data: { companyId: company.id, code: 'SEM', name: 'Semester', category: 'ABSENCE' } });
  const input = { userId: user.id, projectId: project.id, activityId: activity.id, date: new Date('2026-10-05'), hours: 8, billable: true };
  const service = createTimeEntryWriteService(db);
  const app = Fastify();
  app.decorate('authenticate', async (req: any) => { req.user = { ...actor, role: req.headers['x-role'] || actor.role }; });
  await app.register(timeRoutes, { prefix: '/time' });
  await app.register(weekRoutes, { prefix: '/weeks' });
  await app.register(userRoutes, { prefix: '/users' });
  t.after(() => app.close());
  const receipts = () => db.timeEntryWriteRequest.count({ where: { companyId: company.id } });
  const rows = () => db.timeEntry.count({ where: { userId: user.id } });
  const lock = () => db.weekLock.findFirstOrThrow({ where: { userId: user.id } });
  const review = async (id: string) => {
    const week = await db.weekLock.findUniqueOrThrow({ where: { id } });
    const details = await app.inject({ url: `/time/week/${week.weekStartDate.toISOString().slice(0, 10)}?userId=${week.userId}` });
    assert.equal(details.statusCode, 200, details.body);
    return { reviewedEntries: details.json().entries.map(({ id, revision }: { id: string; revision: number }) => ({ id, revision })) };
  };
  const approve = async (id: string, role = 'ADMIN') => app.inject({
    method: 'POST', url: `/weeks/${id}/approve`, headers: { 'x-role': role }, payload: await review(id),
  });
  return { actor, user, company, project, activity, input, service, app, receipts, rows, lock, review, approve };
}

async function copyFixture(t: TestContext) {
  const c = await setup(t);
  const first = await c.service.create(c.actor, { ...c.input, note: 'Privat', startTime: '07:00', endTime: '15:00', gpsLat: 55, gpsLng: 12 }, randomUUID());
  const second = await c.service.create(c.actor, { ...c.input, hours: 2, billable: false }, randomUUID());
  const rows = [{ id: second.id, revision: 1, hours: 1.25 }, { id: first.id, revision: 1, hours: 6.75 }];
  const payload = { sourceDate: '2026-10-05', date: '2026-10-12', userId: c.user.id, rows, targetRows: [] };
  const send = (change = {}, requestKey = randomUUID(), role = 'EMPLOYEE') => c.app.inject({
    method: 'POST', url: '/time/operations', headers: { 'x-role': role },
    payload: { operation: 'COPY_DAY', requestKey, payload: { ...payload, ...change } },
  });
  const copied = () => db.timeEntry.findMany({ where: { userId: c.user.id, date: new Date(payload.date) }, orderBy: { hours: 'asc' } });
  return { ...c, send, copied, selected: rows };
}

test('copy day: two adjusted rows commit together and parallel retries replay the entire receipt', async t => {
  const c = await copyFixture(t);
  const key = randomUUID();
  const results = await Promise.all([c.send({}, key), c.send({}, key)]);
  for (const response of results) assert.equal(response.statusCode, 200, response.body);
  const rows = await c.copied();
  assert.equal(rows.length, 2);
  assert.deepEqual(results.map(r => r.json().outcome).sort(), ['CREATED', 'REPLAYED']);
  for (const response of results) {
    assert.equal(response.json().operation, 'COPY_DAY');
    assert.deepEqual(response.json().resultIds, rows.map(row => row.id));
    assert.equal(response.json().requestKey, key);
    assert.equal('approvedBillingRateSnapshot' in response.json(), false);
  }
  assert.deepEqual(rows.map(row => [row.hours, row.billable]), [[1.25, false], [6.75, true]]);
  assert.ok(rows.every(row => row.projectId === c.project.id && row.activityId === c.activity.id && row.status === 'SUBMITTED'
    && row.note === null && row.startTime === null && row.endTime === null && row.gpsLat === null && row.gpsLng === null
    && row.approverId === null && row.invoiceStatus === 'UNINVOICED'));
  assert.equal(await db.weekLock.count({ where: { userId: c.user.id, status: 'SUBMITTED' } }), 2);
  assert.equal(await db.obsidianSyncEvent.count({ where: { companyId: c.company.id } }), 4);
  assert.equal(await db.auditLog.count({ where: { userId: c.user.id, action: 'CREATE' } }), 4);
  assert.equal((await c.send({ rows: [c.selected[0]] }, key)).json().code, 'WRITE_KEY_CONFLICT');
  await assert.rejects(c.service.create(c.actor, c.input, key), { code: 'WRITE_KEY_CONFLICT' });
  assert.equal((await c.send()).json().code, 'COPY_TARGET_CHANGED');
  assert.equal(await c.rows(), 4);
  assert.equal(await c.receipts(), 3);
});

test('copy day: independent simultaneous requests cannot both add to the same reviewed day', async t => {
  const c = await copyFixture(t);
  const results = await Promise.all([c.send(), c.send()]);
  assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 409]);
  assert.equal((await c.copied()).length, 2);
  assert.equal(await c.receipts(), 3);
});

test('copy day: changed source, wrong date, other user, inactive job and approved week are blocked', async t => {
  const c = await copyFixture(t);
  const foreign = await copyFixture(t);
  assert.equal((await c.send({}, randomUUID(), 'ACCOUNTANT')).statusCode, 403);
  assert.equal((await c.send({ userId: foreign.user.id })).statusCode, 403);
  assert.equal((await c.send({ userId: foreign.user.id, rows: foreign.selected }, randomUUID(), 'SUPERVISOR')).json().code, 'COPY_SOURCE_CHANGED');
  assert.equal((await c.send({ sourceDate: '2026-10-06' })).json().code, 'COPY_SOURCE_CHANGED');
  await db.project.update({ where: { id: c.project.id }, data: { active: false } });
  assert.equal((await c.send()).json().code, 'INVALID_REFERENCE');
  await db.project.update({ where: { id: c.project.id }, data: { active: true } });
  await c.service.update(c.actor, c.selected[1].id, { billable: false }, 1, randomUUID());
  assert.equal((await c.send()).json().code, 'COPY_SOURCE_CHANGED');
  await db.weekLock.create({ data: { userId: c.user.id, weekStartDate: new Date('2026-10-12'), status: 'APPROVED' } });
  assert.equal((await c.send({ rows: [c.selected[0]] })).json().code, 'WEEK_APPROVED');
  assert.equal((await c.copied()).length, 0);
  assert.equal(await c.receipts(), 3);
  assert.equal(await foreign.rows(), 2);
});

test('copy day: invalid second row rolls back the first row, audit, outbox, lock and receipt', async t => {
  const c = await copyFixture(t);
  const absence = await db.activity.findFirstOrThrow({ where: { companyId: c.company.id, category: 'ABSENCE' } });
  await c.service.update(c.actor, c.selected[1].id, { activityId: absence.id, projectId: null }, 1, randomUUID());
  const counts = () => Promise.all([c.rows(), c.receipts(), db.auditLog.count({ where: { userId: c.user.id } }),
    db.obsidianSyncEvent.count({ where: { companyId: c.company.id } }), db.weekLock.count({ where: { userId: c.user.id } })]);
  const before = await counts();
  const response = await c.send({ rows: [c.selected[0], { ...c.selected[1], revision: 2 }] });
  assert.equal(response.json().code, 'COPY_ABSENCE');
  assert.deepEqual(await counts(), before);
});

test('copy day: manager can copy within a colleague’s account after reviewing existing destination hours', async t => {
  const c = await copyFixture(t);
  const colleague = await db.user.create({ data: { companyId: c.company.id, name: 'TEST', email: `${randomUUID()}@test.invalid`, password: 'TEST' } });
  const source = await c.service.create(c.actor, { ...c.input, userId: colleague.id }, randomUUID());
  const target = await c.service.create(c.actor, { ...c.input, userId: colleague.id, date: new Date('2026-10-12'), hours: 20 }, randomUUID());
  const copy = (hours: number, revision = 1) => c.send({
    userId: colleague.id, rows: [{ id: source.id, revision: 1, hours }], targetRows: [{ id: target.id, revision }],
  }, randomUUID(), 'SUPERVISOR');
  assert.equal((await copy(3, 2)).json().code, 'COPY_TARGET_CHANGED');
  assert.equal((await copy(4.01)).json().code, 'COPY_DAY_LIMIT');
  assert.equal((await copy(4)).statusCode, 200);
  assert.equal(await db.timeEntry.count({ where: { userId: colleague.id } }), 3);
  assert.equal(await c.rows(), 2);
});

test('time writes: a day accepts 24 hours exactly and rejects excess time without side effects', async t => {
  const c = await setup(t);
  const first = await c.service.create(c.actor, { ...c.input, hours: 12.35 }, randomUUID());
  const second = await c.service.create(c.actor, { ...c.input, hours: 11.65 }, randomUUID());
  const over = await c.app.inject({ method: 'POST', url: '/time/operations', payload: {
    operation: 'CREATE', requestKey: randomUUID(), payload: { ...c.input, date: '2026-10-05', hours: 0.01 },
  } });
  assert.equal(over.statusCode, 400);
  assert.equal(over.json().code, 'DAY_HOURS_LIMIT');
  await assert.rejects(c.service.update(c.actor, second.id, { hours: 11.66 }, 1, randomUUID()), { code: 'DAY_HOURS_LIMIT' });
  assert.equal((await db.timeEntry.findUniqueOrThrow({ where: { id: second.id } })).hours, 11.65);
  assert.equal(await c.rows(), 2);
  assert.equal(await c.receipts(), 2);
  assert.equal(await db.auditLog.count({ where: { userId: c.user.id } }), 2);
  assert.equal(await db.obsidianSyncEvent.count({ where: { companyId: c.company.id } }), 2);
  await c.service.update(c.actor, first.id, { hours: 12.34 }, 1, randomUUID());
  await c.service.update(c.actor, second.id, { hours: 11.66 }, 1, randomUUID());
});

test('time writes: moving an entry checks the destination person and the whole UTC date', async t => {
  const c = await setup(t);
  const colleague = await db.user.create({ data: { companyId: c.company.id, name: 'TEST', email: randomUUID() + '@test.invalid', password: 'TEST' } });
  await db.timeEntry.create({ data: { ...c.input, date: new Date('2026-10-05T23:59:59.999Z'), hours: 23 } });
  const next = await c.service.create(c.actor, { ...c.input, date: new Date('2026-10-06') }, randomUUID());
  const other = await c.service.create(c.actor, { ...c.input, userId: colleague.id }, randomUUID());
  await assert.rejects(c.service.update(c.actor, next.id, { date: c.input.date }, 1, randomUUID()), { code: 'DAY_HOURS_LIMIT' });
  await assert.rejects(c.service.update(c.actor, other.id, { userId: c.user.id }, 1, randomUUID()), { code: 'DAY_HOURS_LIMIT' });
  assert.equal((await db.timeEntry.findUniqueOrThrow({ where: { id: other.id } })).userId, colleague.id);
  assert.equal((await db.timeEntry.findUniqueOrThrow({ where: { id: next.id } })).date.toISOString().slice(0, 10), '2026-10-06');
  await c.service.update(c.actor, other.id, { userId: c.user.id, hours: 1 }, 1, randomUUID());
});

test('time writes: two concurrent 8-hour saves both succeed exactly once', async t => {
  const c = await setup(t);
  const keys = [randomUUID(), randomUUID()];
  const save = (key: string) => c.service.create(c.actor, c.input, key);
  const results = await Promise.all(keys.map(save));
  assert.notEqual(results[0].id, results[1].id);
  const replayed = await Promise.all(keys.map(save));
  assert.deepEqual(replayed.map(row => row.id), results.map(row => row.id));
  assert.equal(await c.rows(), 2);
  assert.equal(await c.receipts(), 2);
});

test('time writes: persistent serialization failures roll back and keep the same key retryable', async t => {
  const c = await setup(t);
  const key = randomUUID();
  let attempts = 0, busy = true;
  db.$use(async (params, next) => {
    if (busy && params.model === 'AuditLog' && params.action === 'create' && params.args.data.userId === c.user.id) {
      attempts++;
      throw Object.assign(new Error('SYNTHETIC_WRITE_CONFLICT'), { code: 'P2034' });
    }
    return next(params);
  });
  await assert.rejects(c.service.create(c.actor, c.input, key), { statusCode: 503, code: 'TIME_WRITE_BUSY' });
  assert.equal(attempts, 3);
  assert.equal(await c.rows(), 0);
  assert.equal(await c.receipts(), 0);
  busy = false;
  await c.service.create(c.actor, c.input, key);
  assert.equal(await c.rows(), 1);
  assert.equal(await c.receipts(), 1);
});

test('time writes: independent concurrent requests cannot take a person over 24 hours', async t => {
  const c = await setup(t);
  const results = await Promise.allSettled([12, 13].map(hours => c.service.create(c.actor, { ...c.input, hours }, randomUUID())));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const failed = results.find(result => result.status === 'rejected');
  assert.equal(failed?.reason.code, 'DAY_HOURS_LIMIT');
  assert.equal(await c.rows(), 1);
  assert.equal(await c.receipts(), 1);
});

test('time writes: new hours have at most two decimals for create, update, copy and vacation', async t => {
  const c = await copyFixture(t);
  const hours = 1.234;
  await assert.rejects(c.service.create(c.actor, { ...c.input, hours }, randomUUID()), { code: 'HOURS_PRECISION' });
  await assert.rejects(c.service.update(c.actor, c.selected[0].id, { hours }, 1, randomUUID()), { code: 'HOURS_PRECISION' });
  const copy = await c.send({ rows: [c.selected[0], { ...c.selected[1], hours }] });
  assert.equal(copy.statusCode, 400);
  assert.equal(copy.json().code, 'HOURS_PRECISION');
  const weekStart = new Date('2026-10-12');
  await assert.rejects(c.service.vacation(c.actor, { weekStart, hoursPerDay: hours, requestKey: randomUUID() }), { code: 'HOURS_PRECISION' });
  assert.equal(await c.receipts(), 2);
  assert.equal(await c.rows(), 2);
  await c.service.create(c.actor, { ...c.input, hours: 1.15 }, randomUUID());
  await db.timeEntry.create({ data: { ...c.input, date: new Date('2026-10-16T13:00:00Z'), hours: 20 } });
  await assert.rejects(c.service.vacation(c.actor, { weekStart, hoursPerDay: 8, requestKey: randomUUID() }), { code: 'WEEK_NOT_EMPTY' });
});

test('time writes: historical hours remain editable without rounding, and a past offline save still replays', async t => {
  const c = await setup(t);
  const legacy = { ...c.input, hours: 1.234 };
  const key = randomUUID();
  const original = await db.timeEntry.create({ data: { ...legacy, offlineLocalId: key, offlineActorUserId: c.actor.id, offlinePayloadHash: createOfflineTimeEntryPayloadHash(legacy) } });
  await db.timeEntry.create({ data: { ...c.input, hours: 23 } });
  const replay = await c.service.create(c.actor, legacy, key);
  assert.equal(replay.id, original.id);
  assert.equal(replay.outcome, 'REPLAYED');
  await c.service.update(c.actor, original.id, { note: 'Rättad kommentar', hours: legacy.hours }, original.revision, randomUUID());
  const current = await db.timeEntry.findUniqueOrThrow({ where: { id: original.id } });
  assert.equal(current.hours, legacy.hours);
  assert.equal(current.note, 'Rättad kommentar');
  assert.equal(await c.rows(), 2);
  await c.service.update(c.actor, original.id, { hours: 1 }, current.revision, randomUUID());
});

test('time writes: concurrent duplicate create, mismatched intent, and deletion tombstone', async t => {
  const c = await setup(t); const key = randomUUID();
  const results = await Promise.all([c.service.create(c.actor, c.input, key), c.service.create(c.actor, c.input, key)]);
  assert.equal(results[0].id, results[1].id); assert.equal(await c.rows(), 1); assert.equal(await c.receipts(), 1);
  assert.equal(await db.auditLog.count({ where: { userId: c.user.id, action: 'CREATE' } }), 1);
  assert.equal(await db.obsidianSyncEvent.count({ where: { companyId: c.company.id } }), 1);
  await assert.rejects(c.service.create(c.actor, { ...c.input, hours: 7 }, key), { code: 'WRITE_KEY_CONFLICT' });
  const deleteKey = randomUUID();
  await c.service.remove(c.actor, results[0].id, 1, deleteKey);
  assert.equal((await c.service.remove(c.actor, results[0].id, 1, deleteKey)).outcome, 'REPLAYED');
  const replay = await c.service.create(c.actor, c.input, key);
  assert.equal(replay.outcome, 'REPLAYED'); assert.equal(replay.resourceExists, false); assert.equal(await c.rows(), 0);
});

test('time writes: stale edit and simultaneous edits never overwrite a winning revision', async t => {
  const c = await setup(t); const row = await c.service.create(c.actor, c.input, randomUUID());
  const changes = await Promise.allSettled([c.service.update(c.actor, row.id, { hours: 3 }, 1, randomUUID()), c.service.update(c.actor, row.id, { hours: 4 }, 1, randomUUID())]);
  assert.equal(changes.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((changes.find(r => r.status === 'rejected') as PromiseRejectedResult).reason.code, 'REVISION_CONFLICT');
  assert.equal((await db.timeEntry.findUniqueOrThrow({ where: { id: row.id } })).revision, 2);
  await assert.rejects(c.service.remove(c.actor, row.id, 1, randomUUID()), { code: 'REVISION_CONFLICT' });
  const key = randomUUID();
  await c.service.update(c.actor, row.id, { note: 'unchanged intent' }, 2, key);
  await c.service.update(c.actor, row.id, { hours: 5 }, 3, randomUUID());
  assert.equal((await c.service.update(c.actor, row.id, { note: 'unchanged intent' }, 2, key)).outcome, 'REPLAYED');
});

test('time writes: audit and outbox failure roll back row, week lock and receipt', async t => {
  const c = await setup(t);
  // A test-only Prisma middleware failure occurs after the row has been written.
  let failure: string | null = 'AuditLog';
  db.$use(async (params, next) => {
    if (failure === params.model && params.action === 'create' && (params.args.data.userId === c.user.id || params.args.data.companyId === c.company.id)) throw new Error('SYNTHETIC_ROLLBACK');
    return next(params);
  });
  for (const model of ['AuditLog', 'ObsidianSyncEvent']) {
    failure = model;
    await assert.rejects(c.service.create(c.actor, c.input, randomUUID()), /SYNTHETIC_ROLLBACK/);
    assert.equal(await c.rows(), 0); assert.equal(await c.receipts(), 0);
    assert.equal(await db.weekLock.count({ where: { userId: c.user.id } }), 0);
  }
  failure = null;
});

test('time writes: vacation is atomic and replays five rows with one receipt', async t => {
  const c = await setup(t); const input = { weekStart: c.input.date, userId: c.user.id, hoursPerDay: 8, requestKey: randomUUID() };
  const first = await c.service.vacation(c.actor, input);
  const second = await c.service.vacation(c.actor, input);
  assert.deepEqual(second.resultIds, first.resultIds); assert.equal(await c.rows(), 5); assert.equal(await c.receipts(), 1);
  await assert.rejects(c.service.vacation(c.actor, { ...input, requestKey: randomUUID() }), { code: 'WEEK_NOT_EMPTY' });
  assert.equal(await c.receipts(), 1);
});

test('time writes: approved, unlocked, edited week can be approved again; revision follows every transition', async t => {
  const c = await setup(t);
  await c.service.vacation(c.actor, { weekStart: c.input.date, userId: c.user.id, hoursPerDay: 8, requestKey: randomUUID() });
  const lock = await c.lock(); const row = await db.timeEntry.findFirstOrThrow({ where: { userId: c.user.id } });
  assert.equal((await c.approve(lock.id)).statusCode, 200);
  await assert.rejects(c.service.update(c.actor, row.id, { hours: 7 }, 1, randomUUID()), { code: 'REVISION_CONFLICT' });
  assert.equal((await c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/unlock` })).statusCode, 200);
  assert.equal((await c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/unlock` })).statusCode, 409);
  await c.service.update(c.actor, row.id, { hours: 7 }, 3, randomUUID());
  const entries = await db.timeEntry.findMany({ where: { userId: c.user.id } });
  assert.ok(entries.every(entry => entry.status === 'SUBMITTED' && entry.revision === 4));
  assert.equal((await c.approve(lock.id)).statusCode, 200);
});

test('week decisions reject unseen changes, duplicated versions and old clients without altering the week', async t => {
  const c = await setup(t);
  const otherProject = await db.project.create({ data: { companyId: c.company.id, code: 'SECOND', name: 'TEST' } });
  for (let day = 5; day < 10; day++) {
    await c.service.create(c.actor, { ...c.input, date: new Date(Date.UTC(2026, 9, day)) }, randomUUID());
  }
  const lock = await c.lock();
  const reviewed = await c.review(lock.id);
  const url = `/weeks/${lock.id}`;
  const decide = (action: 'approve' | 'reject', payload: object) => c.app.inject({
    method: 'POST', url: url + '/' + action, payload: { ...payload, ...(action === 'reject' && { comment: 'TEST' }) },
  });
  const first = reviewed.reviewedEntries[0];
  await c.service.update(c.actor, first.id, { projectId: otherProject.id }, first.revision, randomUUID());
  const current = await c.review(lock.id);
  for (const action of ['approve', 'reject'] as const) {
    const stale = await decide(action, reviewed);
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().code, 'WEEK_REVIEW_CHANGED');
    assert.equal((await decide(action, {})).statusCode, 428);
    assert.equal((await decide(action, { reviewedEntries: current.reviewedEntries.slice(1) })).statusCode, 409);
    assert.equal((await decide(action, { reviewedEntries: [current.reviewedEntries[1], ...current.reviewedEntries.slice(1)] })).statusCode, 409);
    assert.equal((await decide(action, { reviewedEntries: [...current.reviewedEntries, { id: randomUUID(), revision: 1 }] })).statusCode, 409);
  }
  assert.equal((await c.lock()).status, 'SUBMITTED');
  assert.equal(await db.auditLog.count({ where: { entityId: lock.id, action: { in: ['APPROVE', 'REJECT'] } } }), 0);
  assert.equal(await db.timeEntry.count({ where: { userId: c.user.id, financialSnapshotCapturedAt: { not: null } } }), 0);
  const accepted = await decide('approve', { reviewedEntries: current.reviewedEntries.reverse() });
  assert.equal(accepted.statusCode, 200, accepted.body);
});

test('time writes: approve racing update preserves approved snapshots or returns conflict', async t => {
  const c = await setup(t);
  await c.service.vacation(c.actor, { weekStart: c.input.date, userId: c.user.id, hoursPerDay: 8, requestKey: randomUUID() });
  const lock = await c.lock(); const row = await db.timeEntry.findFirstOrThrow({ where: { userId: c.user.id } });
  const payload = await c.review(lock.id);
  const [approval, edit] = await Promise.allSettled([
    c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/approve`, payload }),
    c.service.update(c.actor, row.id, { hours: 7 }, 1, randomUUID()),
  ]);
  assert.equal(approval.status, 'fulfilled');
  const response = (approval as PromiseFulfilledResult<any>).value;
  assert.ok([200, 409].includes(response.statusCode), response.body);
  const current = await db.timeEntry.findUniqueOrThrow({ where: { id: row.id } });
  if (response.statusCode === 200) {
    assert.equal(current.status, 'APPROVED'); assert.ok(current.financialSnapshotCapturedAt);
    assert.equal(edit.status, 'rejected');
    assert.equal(current.revision, 2);
  } else assert.equal(edit.status, 'fulfilled');
});

test('time writes: approval and rejection racing never split a week or its financial snapshots', async t => {
  const c = await setup(t);
  await c.service.vacation(c.actor, { weekStart: c.input.date, hoursPerDay: 8, requestKey: randomUUID() });
  const lock = await c.lock();
  const payload = await c.review(lock.id);
  const responses = await Promise.all([
    c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/approve`, payload }),
    c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/reject`, payload: { ...payload, comment: 'TEST' } }),
  ]);
  assert.equal(responses.filter(response => response.statusCode === 200).length, 1);
  for (const response of responses) assert.ok([200, 400, 409].includes(response.statusCode), response.body);
  const expected = responses[0].statusCode === 200 ? 'APPROVED' : 'REJECTED';
  assert.equal((await c.lock()).status, expected);
  const entries = await db.timeEntry.findMany({ where: { userId: c.user.id } });
  assert.equal(entries.length, 5);
  assert.ok(entries.every(row => row.status === expected && row.revision === 2));
  assert.ok(entries.every(row => !!row.financialSnapshotCapturedAt === (expected === 'APPROVED')));
  assert.equal(await db.auditLog.count({ where: { entityId: lock.id, action: { in: ['APPROVE', 'REJECT'] } } }), 1);
});

test('time writes: same key is isolated by actor/company and foreign references are rejected', async t => {
  const c = await setup(t); const other = await setup(t); const key = randomUUID();
  const a = await c.service.create(c.actor, c.input, key);
  const b = await other.service.create(other.actor, other.input, key);
  assert.notEqual(a.id, b.id);
  await assert.rejects(c.service.create(c.actor, { ...c.input, projectId: other.project.id }, randomUUID()), { code: 'INVALID_REFERENCE' });
  await assert.rejects(c.service.update(other.actor, a.id, { hours: 1 }, 1, randomUUID()), { code: 'NOT_FOUND' });
  await assert.rejects(c.service.create({ ...c.actor, role: 'ACCOUNTANT' }, c.input, randomUUID()), { code: 'FORBIDDEN' });
});

test('time write HTTP contract: revision required, stable acknowledgment and supervisor-safe response', async t => {
  const c = await setup(t);
  const operation = { operation: 'CREATE', requestKey: randomUUID(), payload: { ...c.input, date: '2026-10-05' } };
  const first = await c.app.inject({ method: 'POST', url: '/time/operations', payload: operation, headers: { 'x-role': 'SUPERVISOR' } });
  assert.equal(first.statusCode, 200, first.body);
  const row = first.json(); assert.equal(row.revision, 1); assert.equal(row.requestKey, operation.requestKey);
  assert.equal('approvedHourlyCostSnapshot' in row, false);
  assert.equal((await c.app.inject({ method: 'DELETE', url: `/time/${row.id}` })).statusCode, 428);
  const replay = await c.app.inject({ method: 'POST', url: '/time/operations', payload: operation, headers: { 'x-role': 'SUPERVISOR' } });
  assert.equal(replay.json().outcome, 'REPLAYED');
});

test('time writes: an unlocked week can be resubmitted and approved without editing time', async t => {
  const c = await setup(t);
  await c.service.vacation(c.actor, { weekStart: c.input.date, userId: c.user.id, hoursPerDay: 8, requestKey: randomUUID() });
  const lock = await c.lock();
  assert.equal((await c.approve(lock.id)).statusCode, 200);
  assert.equal((await c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/unlock` })).statusCode, 200);
  const response = await c.app.inject({ method: 'POST', url: '/weeks/submit', payload: { weekStartDate: '2026-10-05' } });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().status, 'SUBMITTED');
  const entries = await db.timeEntry.findMany({ where: { userId: c.user.id } });
  assert.ok(entries.every(row => row.hours === 8 && row.revision === 4 && row.status === 'SUBMITTED'));
  assert.equal((await c.approve(lock.id)).statusCode, 200);
});

test('incomplete week approval is opt-in for the owner and keeps role, state and empty-week guards', async t => {
  const c = await setup(t);
  const entry = await c.service.create(c.actor, c.input, randomUUID());
  const lock = await c.lock();
  const approve = (id = lock.id, role = 'ADMIN') => c.approve(id, role);
  assert.equal((await approve()).statusCode, 400);
  for (const role of ['SUPERVISOR','EMPLOYEE','ACCOUNTANT']) {
    assert.equal((await c.app.inject({ method: 'PUT', url: `/users/${c.user.id}`, headers: { 'x-role': role }, payload: { allowIncompleteWeekApproval: true } })).statusCode, 403);
  }
  assert.equal((await c.app.inject({ method: 'PUT', url: `/users/${c.user.id}`, payload: { allowIncompleteWeekApproval: 'true' } })).statusCode, 400);
  const before = (await c.app.inject({ url: '/weeks' })).json()[0];
  assert.equal(before.isCompleteForApproval, false); assert.equal(before.missingRequiredWeekdays.length, 4);
  const allowed = await c.app.inject({ method: 'PUT', url: `/users/${c.user.id}`, payload: { allowIncompleteWeekApproval: true, hourlyCost: 500 } });
  assert.equal(allowed.statusCode, 200, allowed.body); assert.equal(allowed.json().allowIncompleteWeekApproval, true);
  const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: c.user.id, action: 'UPDATE' } });
  assert.equal(JSON.parse(audit.oldValue!).allowIncompleteWeekApproval, false);
  assert.equal(JSON.parse(audit.newValue!).allowIncompleteWeekApproval, true);
  const after = (await c.app.inject({ url: '/weeks' })).json()[0];
  assert.equal(after.isCompleteForApproval, true); assert.equal(after.missingRequiredWeekdays.length, 4);
  assert.equal((await approve(lock.id,'SUPERVISOR')).statusCode, 403);
  await db.timeEntry.update({ where: { id: entry.id }, data: { status: 'DRAFT' } });
  assert.equal((await approve()).statusCode, 409);
  await db.timeEntry.update({ where: { id: entry.id }, data: { status: 'SUBMITTED' } });
  assert.equal((await approve()).statusCode, 200);
  const row = await db.timeEntry.findUniqueOrThrow({ where: { id: entry.id } });
  assert.equal(row.hours, 8); assert.equal(row.status, 'APPROVED'); assert.equal(row.approvedHourlyCostSnapshot, 500); assert.ok(row.financialSnapshotCapturedAt);
  const approvalAudit = await db.auditLog.findFirstOrThrow({ where: { entityId: lock.id, action: 'APPROVE' } });
  assert.equal(JSON.parse(approvalAudit.newValue!).incompleteWeekException, true);
  assert.equal((await approve()).statusCode, 400);
  const empty = await db.weekLock.create({ data: { userId: c.user.id, weekStartDate: new Date('2026-10-12'), status: 'SUBMITTED' } });
  assert.equal((await approve(empty.id)).statusCode, 400);
  const emptySummary = (await c.app.inject({ url: '/weeks' })).json().find((row: any) => row.id === empty.id);
  assert.equal(emptySummary.isCompleteForApproval, false);
  const other = await setup(t);
  assert.equal((await c.app.inject({ method: 'PUT', url: `/users/${other.user.id}`, payload: { allowIncompleteWeekApproval: true } })).statusCode, 404);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: other.user.id } })).allowIncompleteWeekApproval, false);
  const colleague = await db.user.create({ data: { companyId: c.company.id, name: 'TEST COLLEAGUE', email: `${randomUUID()}@test.invalid`, password: 'TEST' } });
  await c.service.create(c.actor, { ...c.input, userId: colleague.id }, randomUUID());
  const colleagueLock = await db.weekLock.findFirstOrThrow({ where: { userId: colleague.id } });
  assert.equal((await approve(colleagueLock.id)).statusCode, 400, 'The reviewers own exception must not apply to colleagues');
});

test('team summary keeps actual empty days without missing-time warnings for an exempt owner', async t => {
  const c = await setup(t);
  await c.service.create(c.actor, c.input, randomUUID());
  const url = '/time/week-summary/2026-10-05';
  const before = await c.app.inject({ url }); assert.equal(before.statusCode, 200, before.body);
  assert.equal(before.json().users[0].missingDays.length, 4);
  assert.equal(before.json().totals.pendingUsers, 1, 'submitted weeks are pending even when missing time');
  assert.equal(before.json().totals.deviationUsers, 0, 'missing time alone has its own filter');
  await c.app.inject({ method: 'PUT', url: `/users/${c.user.id}`, payload: { allowIncompleteWeekApproval: true } });
  const after = (await c.app.inject({ url })).json().users[0];
  assert.equal(after.allowIncompleteWeekApproval, true); assert.equal(after.days.length, 7); assert.equal(after.totalHours, 8);
  assert.equal(after.missingDays.length, 0); assert.equal(after.attentionStatus, 'PENDING');
  assert.ok(after.days.every((day: any) => !day.expected && !day.warnings.includes('Saknar tid')));
  await c.service.update(c.actor, (await db.timeEntry.findFirstOrThrow({ where: { userId: c.user.id } })).id, { hours: 11 }, 1, randomUUID());
  const high = (await c.app.inject({ url })).json();
  assert.ok(high.users[0].deviations.some((item: any) => item.type === 'Mer än 10 h'));
  assert.equal(high.totals.pendingUsers, 1);
  assert.equal(high.totals.deviationUsers, 1);
  await c.app.inject({ method: 'PUT', url: `/users/${c.user.id}`, payload: { allowIncompleteWeekApproval: false } });
  const mixed = (await c.app.inject({ url })).json();
  assert.equal(mixed.users[0].attentionStatus, 'MISSING');
  assert.equal(mixed.totals.missingUsers, 1);
  assert.equal(mixed.totals.pendingUsers, 1);
  assert.equal(mixed.totals.deviationUsers, 1);
  assert.equal(mixed.totals.needsActionUsers, 1);
  const lock = await c.lock();
  assert.equal((await c.app.inject({ method: 'POST', url: `/weeks/${lock.id}/reject`, payload: { ...await c.review(lock.id), comment: 'TEST' } })).statusCode, 200);
  const rejected = (await c.app.inject({ url })).json();
  assert.equal(rejected.users[0].attentionStatus, 'REJECTED');
  assert.equal(rejected.totals.missingUsers, 1);
  assert.equal(rejected.totals.pendingUsers, 0);
  assert.equal(rejected.totals.deviationUsers, 1);
});

test('team summary keeps calendar dates in Stockholm and does not flag vacation as internal work', async t => {
  const c = await setup(t);
  const weekStart = new Date('2025-03-24');
  await c.service.vacation(c.actor, { weekStart, userId: c.user.id, hoursPerDay: 8, requestKey: randomUUID() });
  const url = '/time/week-summary/2025-03-24';
  const summary = (await c.app.inject({ url })).json();
  const person = summary.users[0];
  assert.deepEqual(person.days.map((d: any) => d.date), [24, 25, 26, 27, 28, 29, 30].map(day => '2025-03-' + day));
  assert.deepEqual(person.days.map((d: any) => d.hours), [8, 8, 8, 8, 8, 0, 0]);
  assert.equal(person.projects[0].projectName, 'Frånvaro');
  assert.equal(person.attentionStatus, 'PENDING');
  assert.equal(summary.totals.deviationUsers, 0);
  assert.equal(summary.totals.pendingUsers, 1);
  assert.equal((await c.approve((await c.lock()).id)).statusCode, 200);
  const approved = (await c.app.inject({ url })).json();
  assert.equal(approved.totals.approvedUsers, 1);
  assert.equal(approved.totals.pendingUsers, 0);
  assert.equal(approved.totals.needsActionUsers, 0);
});

test('user week exception rolls back if its audit cannot be written', async t => {
  const c = await setup(t);
  const fn = `fail_week_flag_${c.user.id.replaceAll('-', '')}`;
  await db.$executeRawUnsafe(`CREATE FUNCTION "${fn}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."entityType"='User' AND NEW."entityId"='${c.user.id}' THEN RAISE EXCEPTION 'SYNTHETIC audit failure'; END IF; RETURN NEW; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER "${fn}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${fn}"()`);
  try {
    const result = await c.app.inject({ method: 'PUT', url: `/users/${c.user.id}`, payload: { allowIncompleteWeekApproval: true } });
    assert.equal(result.statusCode, 500);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: c.user.id } })).allowIncompleteWeekApproval, false);
  } finally {
    await db.$executeRawUnsafe(`DROP TRIGGER "${fn}" ON "AuditLog"`);
    await db.$executeRawUnsafe(`DROP FUNCTION "${fn}"()`);
  }
});
