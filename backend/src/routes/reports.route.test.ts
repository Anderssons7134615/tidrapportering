import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import ExcelJS from 'exceljs';
import { prisma } from '../lib/prisma.js';
import reportRoutes from './reports.js';

const period = 'from=2026-12-21&to=2027-01-20';
const scope = {
  user: { companyId: 'company-a' },
  date: { gte: new Date('2026-12-21'), lte: new Date('2027-01-20T23:59:59.999Z') },
};
const approved = {
  id: 'e1', userId: 'u1', status: 'APPROVED', hours: 7.25, date: scope.date.gte,
  user: { id: 'u1', name: 'Testperson', email: 'test@example.test' },
  activity: { id: 'a1', name: 'Arbete', code: 'ARB', category: 'WORK' },
};

async function setup(t: TestContext) {
  const app = Fastify();
  app.decorate('authenticate', async (request: any) => {
    request.user = { id: 'viewer', role: request.headers.role, companyId: 'company-a' };
  });
  await app.register(reportRoutes);
  t.after(() => app.close());

  const { findMany, groupBy } = prisma.timeEntry;
  const transaction = prisma.$transaction, audit = prisma.auditLog.create, settings = prisma.settings.findUnique;
  t.after(() => {
    prisma.timeEntry.findMany = findMany;
    prisma.timeEntry.groupBy = groupBy;
    prisma.$transaction = transaction;
    prisma.auditLog.create = audit;
    prisma.settings.findUnique = settings;
  });
  const approvedQueries: any[] = [], reviewQueries: any[] = [], transactions: any[] = [];
  (prisma.timeEntry as any).findMany = async (args: any) => {
    approvedQueries.push(args);
    return [approved];
  };
  (prisma.timeEntry as any).groupBy = async (args: any) => {
    reviewQueries.push(args);
    return [
      { userId: 'u1', date: scope.date.lte, status: 'SUBMITTED', _sum: { hours: 2.75 } },
      { userId: 'u1', date: new Date('2027-01-02'), status: 'REJECTED', _sum: { hours: 4 } },
    ];
  };
  (prisma as any).$transaction = async (queries: Promise<unknown>[], options: unknown) => {
    transactions.push(options);
    return Promise.all(queries);
  };
  (prisma.auditLog as any).create = async () => ({});
  (prisma.settings as any).findUnique = async () => null;
  const read = (role: string, url = '/salary?' + period) => app.inject({ method: 'GET', url, headers: { role } });
  return { read, approvedQueries, reviewQueries, transactions };
}

test('payroll review uses the same company, person, inclusive dates and snapshot as the approved report', async t => {
  const { read, approvedQueries, reviewQueries, transactions } = await setup(t);
  for (const role of ['ADMIN', 'SUPERVISOR']) {
    const filter = role === 'ADMIN' ? { userId: 'u1' } : {};
    const response = await read(role, '/salary?' + period + (filter.userId ? '&userId=u1&format=json' : ''));
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(transactions.pop(), { isolationLevel: 'RepeatableRead' });
    assert.deepEqual(approvedQueries.pop().where, { ...scope, ...filter, status: 'APPROVED' });
    assert.deepEqual(reviewQueries.pop(), {
      by: ['userId', 'date', 'status'],
      where: { ...scope, ...filter, status: { not: 'APPROVED' } },
      _sum: { hours: true },
    });
    const data = response.json();
    assert.deepEqual(data.unapprovedDays, [
      { userId: 'u1', date: '2027-01-20', status: 'SUBMITTED', hours: 2.75 },
      { userId: 'u1', date: '2027-01-02', status: 'REJECTED', hours: 4 },
    ]);
    assert.deepEqual(data.totals, { totalHours: 7.25, uniqueUsers: 1 });
    assert.deepEqual(data.entries.map((entry: any) => entry.id), ['e1']);
    assert.equal(data.summaryRows[0].activities[0].hours, 7.25);
  }
});

test('accountants only read approved payroll, employees and invalid dates cannot query either set', async t => {
  const { read, approvedQueries, reviewQueries } = await setup(t);
  assert.equal((await read('EMPLOYEE')).statusCode, 403);
  assert.equal((await read('ADMIN', '/salary?from=2026-02-29&to=2026-03-01')).statusCode, 400);
  assert.equal((await read('SUPERVISOR', '/salary?from=2026-03-02&to=2026-03-01')).statusCode, 400);
  assert.equal(approvedQueries.length, 0);
  const response = await read('ACCOUNTANT', '/salary?' + period + '&userId=u1&format=json');
  assert.equal(response.statusCode, 200);
  assert.equal('unapprovedDays' in response.json(), false);
  assert.deepEqual(approvedQueries[0].where, { ...scope, userId: 'u1', status: 'APPROVED' });
  assert.equal(reviewQueries.length, 0);
});

test('payroll CSV uses actual tab separators for the saved Tab setting', async t => {
  const { read } = await setup(t);
  (prisma.settings as any).findUnique = async () => ({ csvDelimiter: '\\t' });
  const response = await read('ADMIN', '/salary?' + period + '&format=csv');
  assert.equal(response.statusCode, 200);
  const [header, row] = response.body.trim().split('\n');
  assert.ok(header.includes('\t'));
  assert.equal(header.split('\t').length, row.split('\t').length);
  assert.equal(response.body.includes('\\t'), false);
});

test('payroll CSV, Excel and accountant files never fetch unapproved time', async t => {
  const { read, approvedQueries, reviewQueries } = await setup(t);
  for (const endpoint of ['salary', 'accountant']) {
    const response = await read('ADMIN', '/' + endpoint + '?' + period + '&userId=u1&format=xlsx');
    assert.equal(response.statusCode, 200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(response.rawPayload).buffer);
    assert.equal(workbook.worksheets[0].rowCount, 2);
    assert.equal(workbook.worksheets[0].getCell('A2').value, approved.user.name);
  }
  const csv = await read('SUPERVISOR', '/salary?' + period + '&userId=u1&format=csv');
  assert.equal(csv.statusCode, 200);
  assert.equal(csv.body.trim().split('\n').length, 2);
  assert.match(csv.body, /7,25/);
  assert.equal(approvedQueries.length, 3);
  for (const query of approvedQueries) assert.deepEqual(query.where, { ...scope, userId: 'u1', status: 'APPROVED' });
  assert.equal(reviewQueries.length, 0);
});
